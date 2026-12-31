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
      // 参考轨去低频、抬响度，克隆音色更稳
      '-af',
      'highpass=f=80,dynaudnorm=f=75:g=10',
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
          // 页面可配；也可用环境变量 CLONE_NFE 兜底
          nfe: Math.max(
            4,
            Math.min(
              32,
              Number(opts.nfe) || Number(process.env.CLONE_NFE) || 8
            )
          ),
          items: cues.map((c, i) => ({ text: c.text, out: segments[i] })),
        },
        null,
        2
      ),
      'utf8'
    );
    // 绝对上限放宽；真正掐断靠「无进度空闲超时」，避免还在跑就被杀
    const timeoutMs = Math.min(
      12 * 60 * 60 * 1000,
      Math.max(3 * 60 * 60 * 1000, cues.length * 60 * 60 * 1000)
    );
    // 单句推理中途往往无日志；空闲超时需大于「最慢单句」
    const idleTimeoutMs = 150 * 60 * 1000;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    if (onProgress) {
      onProgress({
        percent: 8,
        stage: 'clone-load',
        message: `加载克隆模型（共 ${cues.length} 句）…`,
      });
    }
    await runInferJob(
      jobPath,
      { hardTimeoutMs: timeoutMs, idleTimeoutMs },
      (p) => {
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
      }
    );

    if (onProgress) {
      onProgress({ percent: 94, stage: 'clone-mix', message: '正在按时间轴混音…' });
    }
    await fs.mkdir(path.dirname(outWav), { recursive: true });
    await mixTimeline(ffmpeg, segments, cues, duration, outWav, {
      fitCueWindow: opts.fitCueWindow !== false,
      voiceGain: Number(opts.voiceGain) || 1.4,
    });
    if (onProgress) {
      onProgress({ percent: 100, stage: 'clone-done', message: '克隆配音完成' });
    }
    return { wavPath: outWav, duration, cueCount: cues.length, engine: 'f5-tts-local' };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function runInferJob(jobPath, timeouts, onLineProgress) {
  const hardTimeoutMs =
    typeof timeouts === 'number'
      ? timeouts
      : Number(timeouts?.hardTimeoutMs) || 12 * 60 * 60 * 1000;
  const idleTimeoutMs =
    typeof timeouts === 'number'
      ? hardTimeoutMs
      : Number(timeouts?.idleTimeoutMs) || 150 * 60 * 1000;
  return new Promise(async (resolve, reject) => {
    const ffmpegBin = await resolveFfmpegBin('ffmpeg');
    const ffmpegDir = ffmpegBin ? path.dirname(ffmpegBin) : '';
    const pathEnv = ffmpegDir
      ? `${ffmpegDir}${path.delimiter}${process.env.PATH || ''}`
      : process.env.PATH;
    const startedAt = Date.now();
    const child = spawn(VENV_PY, ['-u', INFER_PY, '--job', jobPath], {
      windowsHide: true,
      cwd: path.join(ROOT, 'tools', 'voice-clone'),
      env: {
        ...process.env,
        PATH: pathEnv,
        PYTHONUTF8: '1',
        PYTHONUNBUFFERED: '1',
        HF_ENDPOINT: process.env.HF_ENDPOINT || 'https://hf-mirror.com',
        HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
        HF_HUB_ENABLE_HF_TRANSFER: '0',
      },
    });
    let outBuf = '';
    let lineBuf = '';
    let settled = false;
    let idleTimer = null;

    const clearTimers = () => {
      if (hardTimer) clearTimeout(hardTimer);
      if (idleTimer) clearTimeout(idleTimer);
    };

    const failTimeout = (kind) => {
      if (settled) return;
      settled = true;
      clearTimers();
      child.kill('SIGKILL');
      const waited = Math.round((Date.now() - startedAt) / 60000);
      reject(
        new Error(
          kind === 'idle'
            ? `本地声音克隆超时（约 ${waited} 分钟无新进度）。CPU 单句可能要十几～几十分钟；可缩短旁白句数，或换 NVIDIA GPU。`
            : `本地声音克隆超时（已等待 ${waited} 分钟，达到上限）。CPU 很慢：请缩短旁白句数，或换有 NVIDIA 显卡的机器。`
        )
      );
    };

    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => failTimeout('idle'), idleTimeoutMs);
    };

    const hardTimer = setTimeout(() => failTimeout('hard'), hardTimeoutMs);
    bumpIdle();

    const feed = (chunk) => {
      const text = chunk.toString();
      outBuf += text;
      lineBuf += text;
      const parts = lineBuf.split(/\r?\n/);
      lineBuf = parts.pop() || '';
      for (const line of parts) {
        if (line.trim()) bumpIdle();
        parseInferProgressLine(line, onLineProgress);
      }
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimers();
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimers();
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

async function mixTimeline(ffmpeg, segments, cues, durationSec, outWav, mixOpts = {}) {
  const fitCueWindow = mixOpts.fitCueWindow !== false;
  const segGain = Math.max(0.5, Math.min(3, Number(mixOpts.voiceGain) || 1.4));
  const ffprobe = await resolveFfmpegBin('ffprobe');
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
    const cue = cues[i] || { startSec: 0, endSec: 2 };
    const delayMs = Math.round(Math.max(0, cue.startSec) * 1000);
    const slot = Math.max(0.6, (cue.endSec || cue.startSec + 2) - cue.startSec);
    let segDur = 0;
    if (ffprobe && fitCueWindow) {
      try {
        segDur = await probeDuration(ffprobe, segments[i]);
      } catch {
        segDur = 0;
      }
    }
    const chain = ['aresample=44100', 'aformat=channel_layouts=mono'];
    if (fitCueWindow && segDur > slot * 1.05) {
      const tempo = Math.min(1.5, Math.max(1.05, segDur / slot));
      chain.push(...atempoChain(tempo));
      const trimEnd = slot.toFixed(3);
      chain.push(`atrim=0:${trimEnd}`, 'asetpts=PTS-STARTPTS');
    }
    chain.push(`adelay=${delayMs}|${delayMs}`, `volume=${segGain.toFixed(3)}`);
    const label = `a${i + 1}`;
    fc += `[${i + 1}:a]${chain.join(',')}[${label}];`;
    mixInputs.push(`[${label}]`);
  }
  fc += `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0[amixed];`;
  fc += `[amixed]dynaudnorm=f=75:g=15,alimiter=limit=0.95[aout]`;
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

/** atempo 单次只支持 0.5~2.0，更快时拆成多级。 */
function atempoChain(tempo) {
  let t = Number(tempo) || 1;
  const parts = [];
  while (t > 2.0) {
    parts.push('atempo=2.0');
    t /= 2.0;
  }
  while (t < 0.5) {
    parts.push('atempo=0.5');
    t /= 0.5;
  }
  if (Math.abs(t - 1) > 0.01) {
    parts.push(`atempo=${t.toFixed(3)}`);
  }
  return parts;
}
