import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCues } from './cues.js';
import { probeDuration, resolveFfmpegBin, runCommand } from './ffmpeg.js';
import { transcribeAudioFile } from './stt.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENV_PY = path.join(ROOT, 'tools', 'voice-clone', '.venv', 'Scripts', 'python.exe');
const INFER_PY = path.join(ROOT, 'tools', 'voice-clone', 'infer.py');

export async function isVoiceCloneReady() {
  try {
    await fs.access(VENV_PY);
    await fs.access(INFER_PY);
    return true;
  } catch {
    return false;
  }
}

/**
 * 用参考音色按解说时间轴念稿（本地 F5-TTS）。
 */
export async function synthesizeScriptWithClone(script, videoPath, outWav, opts = {}) {
  const refAudio = opts.refAudio;
  let refText = String(opts.refText || '').trim();
  if (!refAudio) {
    throw new Error('声音克隆需要上传参考录音（建议 8~15 秒清晰口播）');
  }
  if (!(await isVoiceCloneReady())) {
    throw new Error('本地声音克隆未安装。请在项目根目录运行: npm run voice-clone:install');
  }
  // F5-TTS 需要「参考音频里说了什么」才能对齐音色；留空则用本机 Windows 转写，不下手写
  if (!refText) {
    try {
      refText = String(await transcribeAudioFile(refAudio) || '').trim();
    } catch (e) {
      throw new Error(
        `未填参考文案，且本机转写失败：${e?.message || e}。请把参考录音里说的话填进「参考录音文案」。`
      );
    }
    if (!refText) {
      throw new Error(
        '未填参考文案，本机也没转写出文字（录音需是清晰口播）。请手动填写「参考录音文案」。'
      );
    }
  }

  const ffmpeg = await resolveFfmpegBin('ffmpeg');
  const ffprobe = await resolveFfmpegBin('ffprobe');
  if (!ffmpeg || !ffprobe) {
    throw new Error('声音克隆时间轴混音需要 ffmpeg');
  }

  let duration = await probeDuration(ffprobe, videoPath);
  if (duration <= 0.1) {
    duration = Math.max(8, Number(script?.estimatedSeconds) || 8);
  }
  const cues = parseCues(script, duration);
  if (!cues.length) {
    throw new Error('解说稿没有可朗读的句子');
  }

  // 参考音频转成 wav，兼容 mp3
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'koubotai-clone-'));
  try {
    const refWav = path.join(work, 'ref.wav');
    await runCommand(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      refAudio,
      '-ac',
      '1',
      '-ar',
      '24000',
      '-t',
      '15',
      refWav,
    ]);

    // 一次加载模型，批量合成全部句子（CPU 下每句单独起进程会反复加载，极易超时）
    const segments = cues.map((_, i) =>
      path.join(work, `seg-${String(i).padStart(2, '0')}.wav`)
    );
    const jobPath = path.join(work, 'job.json');
    await fs.writeFile(
      jobPath,
      JSON.stringify(
        {
          ref: refWav,
          refText,
          speed: 1,
          nfe: 8,
          items: cues.map((c, i) => ({ text: c.text, out: segments[i] })),
        },
        null,
        2
      ),
      'utf8'
    );
    // 加载约数分钟 + 每句 CPU 约 10~25 分钟；按句数放宽，上限 6 小时
    const timeoutMs = Math.min(
      6 * 60 * 60 * 1000,
      Math.max(90 * 60 * 1000, cues.length * 30 * 60 * 1000)
    );
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    if (onProgress) {
      onProgress({
        percent: 8,
        stage: 'clone-load',
        message: `加载克隆模型（共 ${cues.length} 句）…`,
      });
    }
    await runInferJob(jobPath, timeoutMs, (p) => {
      if (!onProgress || !p) return;
      if (p.kind === 'load') {
        onProgress({
          percent: Math.min(18, 8 + (p.loaded || 0) / 40),
          stage: 'clone-load',
          message: p.message || '加载克隆模型…',
        });
        return;
      }
      if (p.kind === 'item' && p.total > 0) {
        const done = Math.max(0, Number(p.index) || 0);
        const total = Number(p.total) || 1;
        // 句间进度：模型加载后约 20%→92%
        const percent = 20 + Math.round((done / total) * 72);
        onProgress({
          percent,
          stage: 'clone-infer',
          message:
            done >= total
              ? `配音完成 ${total}/${total}`
              : `克隆配音 ${Math.min(done + 1, total)}/${total}：${p.preview || '…'}`,
        });
      }
    });

    if (onProgress) {
      onProgress({ percent: 94, stage: 'clone-mix', message: '正在按时间轴混音…' });
    }
    await fs.mkdir(path.dirname(outWav), { recursive: true });
    await mixTimeline(ffmpeg, segments, cues, duration, outWav);
    if (onProgress) {
      onProgress({ percent: 100, stage: 'clone-done', message: '克隆配音完成' });
    }
    return { wavPath: outWav, duration, cueCount: cues.length, engine: 'f5-tts-local' };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function runInferJob(jobPath, timeoutMs, onLineProgress) {
  return new Promise(async (resolve, reject) => {
    const ffmpegBin = await resolveFfmpegBin('ffmpeg');
    const ffmpegDir = ffmpegBin ? path.dirname(ffmpegBin) : '';
    const pathEnv = ffmpegDir
      ? `${ffmpegDir}${path.delimiter}${process.env.PATH || ''}`
      : process.env.PATH;
    const child = spawn(VENV_PY, [INFER_PY, '--job', jobPath], {
      windowsHide: true,
      cwd: path.join(ROOT, 'tools', 'voice-clone'),
      env: {
        ...process.env,
        PATH: pathEnv,
        PYTHONUTF8: '1',
        HF_ENDPOINT: process.env.HF_ENDPOINT || 'https://hf-mirror.com',
        HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
        HF_HUB_ENABLE_HF_TRANSFER: '0',
      },
    });
    let outBuf = '';
    let lineBuf = '';
    const feed = (chunk) => {
      const text = chunk.toString();
      outBuf += text;
      lineBuf += text;
      const parts = lineBuf.split(/\r?\n/);
      lineBuf = parts.pop() || '';
      for (const line of parts) {
        parseInferProgressLine(line, onLineProgress);
      }
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(
        new Error(
          `本地声音克隆超时（已等待 ${Math.round(timeoutMs / 60000)} 分钟）。CPU 很慢：可缩短旁白句数，或换有 NVIDIA 显卡的机器。`
        )
      );
    }, timeoutMs);
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (lineBuf.trim()) parseInferProgressLine(lineBuf, onLineProgress);
      if (code === 0) resolve(outBuf);
      else {
        reject(new Error(`F5-TTS 失败: ${summarizeInferFailure(outBuf, code)}`));
      }
    });
  });
}

function parseInferProgressLine(line, onLineProgress) {
  if (typeof onLineProgress !== 'function') return;
  const s = String(line || '').trim();
  if (!s) return;
  const item = s.match(/^\[(\d+)\/(\d+)\]\s*gen:\s*(.*)$/i);
  if (item) {
    const index = Number(item[1]) - 1;
    const total = Number(item[2]);
    onLineProgress({
      kind: 'item',
      index,
      total,
      preview: String(item[3] || '').replace(/\.\.\.$/, '').trim(),
    });
    return;
  }
  const ok = s.match(/^OK\s+/i);
  if (ok) return;
  const done = s.match(/^DONE\s+count=(\d+)/i);
  if (done) {
    const total = Number(done[1]) || 0;
    onLineProgress({ kind: 'item', index: total, total, preview: '' });
    return;
  }
  if (/^Load F5|^loaded \d+ tensors|^Load vocos|^batch items=/i.test(s)) {
    const loadedMatch = s.match(/loaded (\d+)/i);
    onLineProgress({
      kind: 'load',
      loaded: loadedMatch ? Number(loadedMatch[1]) : 0,
      message: s.slice(0, 80),
    });
  }
}

/** 从推理日志里抽出真正错误，避免把加载进度截成「模型未下全」误导。 */
function summarizeInferFailure(outBuf, code) {
  const text = String(outBuf || '').trim();
  if (!text) {
    if (code === 1455 || code === 3221225477) {
      return '内存不足（进程崩溃）。请关掉其它程序或增大 Windows 页面文件后重试。';
    }
    return `进程异常退出 code=${code}`;
  }
  const lower = text.toLowerCase();
  if (/1455|页面文件太小|内存不足/.test(text)) {
    return '内存不足（WinError 1455）。请关掉浏览器等占内存程序后重试；CPU 模式也很慢。';
  }
  if (/本地模型不完整|请先运行:\s*npm run voice-clone:prefetch/.test(text)) {
    return '本地模型不完整。请运行 npm run voice-clone:prefetch';
  }
  if (/参考录音文案|cloneRefText|No reference text|transcrib/i.test(text) && /whisper|offline|OfflineMode|必须填写/i.test(text)) {
    return '「我的声音」必须填写参考录音文案（离线模式不能自动转写）。';
  }
  if (
    /egress quota|WinError 10060/.test(text) ||
    (/OfflineModeIsEnabled|Cannot reach https:\/\/(huggingface\.co|hf-mirror\.com)/.test(text) &&
      /prefetch|snapshot|hf_hub_download|vocos-mel|F5-TTS|whisper/i.test(text))
  ) {
    return '模型下载/联网失败。若本地已 prefetch 过，请填写参考文案后重试；否则运行 npm run voice-clone:prefetch';
  }
  // 取 Traceback 最后一段，或末尾非进度行
  const tb = text.lastIndexOf('Traceback (most recent call last):');
  if (tb >= 0) {
    const slice = text.slice(tb);
    const errLine = slice
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /Error|Exception|失败|不足/i.test(l))
      .pop();
    return (errLine || slice.replace(/\s+/g, ' ').trim()).slice(0, 500);
  }
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^(Load |vocab|token|model|ref_text|gen_text|Converting|Using |Generating|\d+%\|)/i.test(l));
  const tail = (lines.length ? lines.slice(-6).join(' | ') : text.slice(-400)).slice(0, 500);
  return tail || `exit ${code}`;
}

async function mixTimeline(ffmpeg, segments, cues, durationSec, outWav) {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-t',
    Math.max(durationSec, 1).toFixed(3),
    '-i',
    'anullsrc=r=44100:cl=mono',
  ];
  for (const seg of segments) {
    args.push('-i', seg);
  }
  let fc = '';
  const mixInputs = ['[0:a]'];
  for (let i = 0; i < segments.length; i++) {
    const delayMs = Math.round(Math.max(0, cues[i].startSec) * 1000);
    const label = `a${i + 1}`;
    fc += `[${i + 1}:a]adelay=${delayMs}|${delayMs}[${label}];`;
    mixInputs.push(`[${label}]`);
  }
  fc += `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0[aout]`;
  args.push(
    '-filter_complex',
    fc,
    '-map',
    '[aout]',
    '-ac',
    '1',
    '-ar',
    '44100',
    outWav
  );
  await runCommand(ffmpeg, args, 300_000);
}
