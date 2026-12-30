import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describeFrames } from './vision.js';
import { probeDuration, resolveFfmpegBin, runCommand } from './ffmpeg.js';

const DEFAULT_MAX_FRAMES = 6;
const HARD_MAX_FRAMES = 24;

/**
 * 抽帧（本机 ffmpeg）→ 视觉模型摘要；若无 ffmpeg 则退回「仅文件名提示」。
 * @param {object} [frameOpts]
 * @param {number} [frameOpts.maxFrames] 最多抽几帧 1~24
 * @param {'even'|'interval'} [frameOpts.strategy] even=均匀；interval=按秒间隔
 * @param {number} [frameOpts.intervalSec] interval 模式下的间隔秒数
 * @param {boolean} [frameOpts.enableVision] 是否把帧送给识图模型
 * @param {boolean} [frameOpts.skipExtract] 跳过抽帧
 */
export async function summarizeVideo(videoPath, mimeType, cfg, frameOpts = {}) {
  const maxFrames = clampInt(frameOpts.maxFrames, 1, HARD_MAX_FRAMES, DEFAULT_MAX_FRAMES);
  const strategy = frameOpts.strategy === 'interval' ? 'interval' : 'even';
  const intervalSec = Math.max(0.5, Number(frameOpts.intervalSec) || 5);
  const enableVision = frameOpts.enableVision !== false;
  const skipExtract = frameOpts.skipExtract === true;

  if (skipExtract) {
    return {
      frameCount: 0,
      duration: 0,
      maxFrames,
      strategy,
      text: [
        '已跳过抽帧。',
        `MIME=${mimeType || 'unknown'}。`,
        '请主要依据用户补充说明写口播。',
      ].join('\n'),
    };
  }

  const ffmpeg = await resolveFfmpegBin('ffmpeg');
  const ffprobe = await resolveFfmpegBin('ffprobe');

  if (!ffmpeg || !ffprobe) {
    return {
      frameCount: 0,
      duration: 0,
      maxFrames,
      strategy,
      text: [
        '未能抽帧（本机未找到 ffmpeg/ffprobe）。',
        `已收到视频文件，MIME=${mimeType || 'unknown'}。`,
        '请结合用户补充说明写口播；若说明不足，按内容需要写一版可改的稿（不限时长）。',
      ].join('\n'),
    };
  }

  let duration = await probeDuration(ffprobe, videoPath);
  if (duration <= 0.1) duration = 12;
  const safeDur = Math.max(0.2, duration);
  const times = buildFrameTimes(safeDur, maxFrames, strategy, intervalSec);
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'narration-frames-'));
  try {
    const frames = [];
    for (let i = 0; i < times.length; i++) {
      const t = times[i];
      const out = path.join(workDir, `frame-${String(i).padStart(2, '0')}.png`);
      try {
        await runCommand(ffmpeg, [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          videoPath,
          '-ss',
          t.toFixed(3),
          '-frames:v',
          '1',
          '-an',
          '-c:v',
          'png',
          out,
        ]);
        const st = await fs.stat(out);
        if (st.size > 0) frames.push(out);
      } catch {
        // 单帧失败则跳过
      }
    }

    if (frames.length === 0) {
      return {
        frameCount: 0,
        duration: safeDur,
        maxFrames,
        strategy,
        text: [
          `已探测视频约 ${safeDur.toFixed(1)} 秒，但抽帧未成功写出图片。`,
          `MIME=${mimeType || 'unknown'}。请补充视频内容说明后重试。`,
        ].join('\n'),
      };
    }

    let vision = '';
    if (enableVision) {
      vision = await describeFrames(frames, safeDur, cfg);
    } else {
      vision = `已抽 ${frames.length} 帧，但未送识图模型（enableVision=false）。请主要依据用户说明写口播。`;
    }

    return {
      frameCount: frames.length,
      duration: safeDur,
      maxFrames,
      strategy,
      intervalSec: strategy === 'interval' ? intervalSec : undefined,
      enableVision,
      text: [
        `视频约 ${safeDur.toFixed(1)} 秒，策略=${strategy}，目标最多 ${maxFrames} 帧，实际抽出 ${frames.length} 帧。`,
        vision,
      ].join('\n'),
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

function buildFrameTimes(safeDur, maxFrames, strategy, intervalSec) {
  const endPad = Math.max(0, safeDur - 0.08);
  if (maxFrames <= 1) {
    return [Math.min(endPad, safeDur / 2)];
  }

  if (strategy === 'interval') {
    const times = [];
    for (let t = 0; t <= endPad + 1e-6 && times.length < maxFrames; t += intervalSec) {
      times.push(Math.min(endPad, Math.max(0, t)));
    }
    if (times.length === 0) times.push(0);
    // 尽量带上接近结尾的一帧
    const last = times[times.length - 1];
    if (endPad - last > intervalSec * 0.4 && times.length < maxFrames) {
      times.push(endPad);
    }
    return times;
  }

  // even：均匀分布
  const count = Math.min(maxFrames, Math.max(2, Math.min(Math.floor(safeDur) || 2, maxFrames)));
  const times = [];
  for (let i = 0; i < count; i++) {
    let t = count === 1 ? safeDur / 2 : (safeDur * i) / (count - 1);
    t = Math.min(Math.max(0, t), endPad);
    times.push(t);
  }
  return times;
}

function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}
