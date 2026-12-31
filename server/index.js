import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFromRequest, publicDefaults, resolveClientConfig } from './config.js';
import { generateNarration, generateNarrationFromTranscript } from './narration.js';
import { burnNarrationOntoVideo } from './overlay.js';
import { transcribeAudioFile } from './stt.js';
import { listInstalledVoices } from './tts.js';
import { createJob, finishJob, getProgress, setProgress } from './progress.js';
import { summarizeVideo } from './video.js';
import { isVoiceCloneReady } from './voiceClone.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(ROOT, '.env') });

const OUT_DIR = path.join(ROOT, 'data', 'outputs');
const UPLOAD_DIR = path.join(ROOT, 'data', 'uploads');

await fs.mkdir(OUT_DIR, { recursive: true });
await fs.mkdir(UPLOAD_DIR, { recursive: true });

const upload = multer({
  dest: UPLOAD_DIR,
  // 不限制时长与上传体积（仍受本机磁盘 / 浏览器超时约束）
});
const uploadVideoAndVoice = upload.fields([
  { name: 'video', maxCount: 1 },
  { name: 'voiceAudio', maxCount: 1 },
  { name: 'cloneRef', maxCount: 1 },
]);

const app = express();
const PORT = Number(process.env.PORT || 5174);

app.use(cors());
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req, res) => {
  const d = publicDefaults();
  res.json({
    ok: true,
    hasDeepSeekKey: d.hasEnvKey,
    chatModel: d.chatModel,
    visionModel: d.visionModel,
    baseUrl: d.baseUrl,
  });
});

app.get('/api/config', async (_req, res) => {
  const d = publicDefaults();
  res.json({
    ...d,
    voiceCloneReady: await isVoiceCloneReady(),
  });
});

app.get('/api/tts/voices', async (_req, res) => {
  try {
    const voices = await listInstalledVoices();
    res.json({
      platform: process.platform,
      voices,
      hint:
        voices.length === 0
          ? '未检测到可用语音。请在 Windows「设置 → 时间和语言 → 语音」安装语音包。'
          : undefined,
    });
  } catch (e) {
    respondError(res, e);
  }
});

app.get('/api/narration/progress/:jobId', (req, res) => {
  const job = getProgress(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: '进度任务不存在或已过期' });
  }
  res.json(job);
});

app.post('/api/narration/topic', async (req, res) => {
  const jobId = String(req.body?.jobId || '').trim();
  try {
    const topic = String(req.body?.topic || '').trim();
    if (!topic) {
      return res.status(400).json({ error: '请填写主题' });
    }
    if (jobId) {
      createJob(jobId);
      setProgress(jobId, { percent: 15, stage: 'write', message: '正在写解说稿…' });
    }
    const cfg = resolveClientConfig(configFromRequest(req));
    const script = await generateNarration(
      `主题模式。请根据以下主题写短视频口播解说稿：\n${topic}`,
      cfg
    );
    if (jobId) setProgress(jobId, { percent: 90, stage: 'save', message: '正在保存…' });
    const saved = await saveScript(script, 'topic');
    if (jobId) finishJob(jobId, true);
    res.json({
      mode: 'topic',
      script,
      savedFile: saved,
      chatModel: cfg.chatModel,
      baseUrl: cfg.baseUrl,
    });
  } catch (e) {
    if (jobId) finishJob(jobId, false, e?.message || String(e));
    respondError(res, e);
  }
});

app.post('/api/narration/video', uploadVideoAndVoice, async (req, res) => {
  const file = req.files?.video?.[0] || null;
  const voiceFile = req.files?.voiceAudio?.[0] || null;
  const cloneRefFile = req.files?.cloneRef?.[0] || null;
  const jobId = String(req.body?.jobId || '').trim();
  const report = (percent, stage, message) => {
    if (jobId) setProgress(jobId, { percent, stage, message });
  };
  try {
    const notes = String(req.body?.notes || '').trim();
    if (!file && !notes) {
      return res.status(400).json({ error: '请上传短视频，或填写视频内容说明' });
    }
    if (jobId) {
      createJob(jobId);
      report(4, 'start', '开始处理…');
    }

    const burnSubtitles = parseBool(req.body?.burnSubtitles, true);
    const useTts = parseBool(req.body?.useTts, true);
    const ttsRate = Number(req.body?.ttsRate ?? 0);
    const ttsVoice = String(req.body?.ttsVoice || '').trim();
    const voiceSource = String(req.body?.voiceSource || 'tts').toLowerCase();
    // 自定义音轨默认：只用上传文件作声音，文案仍按视频生成；转写需显式打开
    const transcribeCustomVoice = parseBool(req.body?.transcribeCustomVoice, false);
    const audioMode = String(req.body?.audioMode || 'replace').toLowerCase();
    const videoVolume = Number(req.body?.videoVolume ?? 0.15);
    const audioVolume = Number(req.body?.audioVolume ?? 1);
    const frameOpts = {
      maxFrames: Number(req.body?.maxFrames ?? 6),
      strategy: String(req.body?.frameStrategy || 'even').toLowerCase(),
      intervalSec: Number(req.body?.frameIntervalSec ?? 5),
      enableVision: parseBool(req.body?.enableVision, true),
      skipExtract: parseBool(req.body?.skipExtract, false),
    };

    const cfg = resolveClientConfig(configFromRequest(req));
    let brief = notes;
    let frameCount = 0;
    let videoDuration = 0;
    let frameMeta = null;
    if (file) {
      report(10, 'frames', '正在抽帧 / 识图…');
      const summary = await summarizeVideo(
        file.path,
        file.mimetype || 'video/mp4',
        cfg,
        frameOpts
      );
      frameCount = summary.frameCount;
      videoDuration = Number(summary.duration) || 0;
      frameMeta = {
        maxFrames: summary.maxFrames,
        strategy: summary.strategy,
        intervalSec: summary.intervalSec,
        enableVision: summary.enableVision,
      };
      brief = [
        videoDuration > 0 ? `视频实际时长约 ${videoDuration.toFixed(1)} 秒，请按该时长写满时间轴口播。` : '',
        summary.text,
        notes ? `用户补充说明：\n${notes}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    }

    let script;
    let transcript = null;
    let scriptSource = 'vision-or-topic';

    if (voiceSource === 'custom' && voiceFile && transcribeCustomVoice) {
      report(28, 'stt', '正在转写自定义录音…');
      const stt = await transcribeAudioFile(voiceFile.path);
      transcript = stt.transcript;
      if (!transcript || transcript.replace(/\s+/g, '').length < 4) {
        throw new Error(
          '自定义录音未识别出有效中文口播。当前文件可能是音效/音乐。请换清晰口播录音，或改用 Windows TTS。'
        );
      }
      report(38, 'write', '正在根据录音写稿…');
      const dur = videoDuration > 0 ? videoDuration : stt.duration;
      script = await generateNarrationFromTranscript(transcript, dur, notes, cfg);
      scriptSource = 'custom-audio-stt';
    } else {
      report(32, 'write', '正在写解说稿…');
      script = await generateNarration(
        `视频模式。请根据以下视频内容摘要写口播解说稿（不限短视频时长）：\n${brief}`,
        cfg
      );
    }

    report(48, 'save', '解说稿已生成，正在保存…');
    const saved = await saveScript(script, 'video');

    const ok = {
      mode: 'video',
      script,
      savedFile: saved,
      frameCount,
      frameConfig: frameMeta,
      usedNotesOnly: !file,
      chatModel: cfg.chatModel,
      visionModel: cfg.visionModel,
      baseUrl: cfg.baseUrl,
      scriptSource,
      transcriptPreview: transcript ? transcript.slice(0, 200) : undefined,
    };

    const cloneRefText = String(req.body?.cloneRefText || '').trim();
    const cloneNfe = Math.max(4, Math.min(32, Number(req.body?.cloneNfe) || 8));
    const voiceGain = Math.max(0.5, Math.min(3, Number(req.body?.voiceGain) || 1.4));
    const fitCueWindow = parseBool(req.body?.fitCueWindow, true);
    const wantVoice =
      voiceSource === 'custom'
        ? Boolean(voiceFile)
        : voiceSource === 'clone'
          ? Boolean(cloneRefFile)
          : useTts;
    if (file && (burnSubtitles || wantVoice)) {
      if (voiceSource === 'custom' && !voiceFile) {
        if (jobId) finishJob(jobId, false, '已选自定义音轨，请上传音频文件');
        return res.status(400).json({ error: '已选自定义音轨，请上传音频文件' });
      }
      if (voiceSource === 'clone' && !cloneRefFile) {
        if (jobId) {
          finishJob(jobId, false, '已选「我的声音」克隆，请上传 8~15 秒清晰口播参考录音');
        }
        return res.status(400).json({
          error: '已选「我的声音」克隆，请上传 8~15 秒清晰口播参考录音',
        });
      }
      report(
        52,
        'voice',
        voiceSource === 'clone'
          ? '正在本地克隆配音（较慢）…'
          : voiceSource === 'custom'
            ? '正在挂载自定义音轨…'
            : '正在合成旁白…'
      );
      const overlay = await burnNarrationOntoVideo({
        sourceVideo: file.path,
        script,
        outDir: OUT_DIR,
        burnSubtitles,
        useTts: voiceSource === 'tts' && useTts,
        ttsRate: Number.isFinite(ttsRate) ? ttsRate : 0,
        ttsVoice,
        voiceMode: voiceSource,
        customVoicePath: voiceSource === 'custom' ? voiceFile.path : null,
        cloneRefPath: voiceSource === 'clone' ? cloneRefFile.path : null,
        cloneRefText,
        cloneNfe,
        voiceGain,
        fitCueWindow,
        audioMode: audioMode === 'mix' ? 'mix' : 'replace',
        videoVolume,
        audioVolume,
        onProgress: (p) => {
          if (!p) return;
          report(
            p.percent ?? 60,
            p.stage || 'voice',
            p.message || '成片合成中…'
          );
        },
      });
      ok.videoFile = overlay.videoFile;
      ok.srtFile = overlay.srtFile;
      ok.ttsFile = overlay.ttsFile;
      ok.audioMode = overlay.audioMode;
      ok.voice = overlay.voice;
      ok.voiceSource = voiceSource;
      ok.videoUrl = `/files/${overlay.videoFile}`;
      ok.srtUrl = `/files/${overlay.srtFile}`;
      if (overlay.ttsFile) ok.ttsUrl = `/files/${overlay.ttsFile}`;
      ok.burnSubtitles = burnSubtitles;
      ok.useTts = voiceSource === 'tts' && useTts;
    }

    if (jobId) finishJob(jobId, true);
    res.json(ok);
  } catch (e) {
    if (jobId) finishJob(jobId, false, e?.message || String(e));
    respondError(res, e);
  } finally {
    if (file?.path) {
      await fs.unlink(file.path).catch(() => {});
    }
    if (voiceFile?.path) {
      await fs.unlink(voiceFile.path).catch(() => {});
    }
    if (cloneRefFile?.path) {
      await fs.unlink(cloneRefFile.path).catch(() => {});
    }
  }
});

app.use('/files', express.static(OUT_DIR));

const dist = path.join(ROOT, 'dist');
try {
  await fs.access(dist);
  app.use(express.static(dist));
  app.get(/^(?!\/api\/|\/files\/).*/, (_req, res) => {
    res.sendFile(path.join(dist, 'index.html'));
  });
} catch {
  // 开发时由 Vite 托管前端
}

app.listen(PORT, () => {
  console.log(`视频解说 API: http://127.0.0.1:${PORT}`);
  console.log(
    process.env.DEEPSEEK_API_KEY
      ? 'DeepSeek: 已配置 DEEPSEEK_API_KEY（页面也可覆盖）'
      : 'DeepSeek: 未配置环境 Key，请在页面设置中填写'
  );
});

function parseBool(v, defaultValue) {
  if (v === undefined || v === null || v === '') return defaultValue;
  if (typeof v === 'boolean') return v;
  const s = String(v).toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return defaultValue;
}

async function saveScript(script, mode) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `narration-${mode}-${stamp}.json`;
  const file = path.join(OUT_DIR, name);
  await fs.writeFile(file, JSON.stringify(script, null, 2), 'utf8');
  return name;
}

function respondError(res, e) {
  const message = e?.message || String(e);
  const payload = { error: message };
  if (/本地声音克隆超时|已等待 .* 分钟/i.test(message)) {
    payload.hint =
      'CPU 克隆很慢（模型只加载一次，但每句仍可能要十几～几十分钟）。请缩短旁白、减少句数，或使用 NVIDIA GPU；有进度时请继续等，勿关页面。';
  } else if (/1455|页面文件|内存不足|进程崩溃|进程异常退出/i.test(message)) {
    payload.hint =
      '本机内存不够跑 F5-TTS（模型已在本地）。请关掉浏览器等程序，或增大 Windows 页面文件后重试。';
  } else if (/参考录音文案|本机转写|转写失败/i.test(message)) {
    payload.hint =
      '克隆需要知道参考音频里说了什么。可手填文案，或确保 Windows 中文语音识别可用后留空自动转写。';
  } else if (/本地模型不完整|voice-clone:prefetch|egress quota|WinError 10060/i.test(message)) {
    payload.hint =
      '模型未下全或下载失败。在项目目录运行 npm run voice-clone:prefetch，完成后再试「我的声音」。';
  } else if (/fetch failed|ECONNREFUSED|ENOTFOUND|Connect/i.test(message)) {
    payload.hint = '连不上模型服务，请检查网络、代理，或页面里的 Base URL / API Key';
  } else if (/ffmpeg|TTS|语音|SAPI|识别|转写|克隆|F5-TTS|voice-clone/i.test(message)) {
    payload.hint =
      '成片需要 ffmpeg；Windows TTS 需中文语音包；「我的声音」需先 npm run voice-clone:install，并上传清晰口播参考录音（不要用音效）。';
  }
  const status = /API Key|未配置|请填写|请上传|不能为空/i.test(message) ? 400 : 500;
  res.status(status).json(payload);
}
