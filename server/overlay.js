import fs from 'node:fs/promises';
import path from 'node:path';
import { cuesToSrt, parseCues } from './cues.js';
import {
  hasAudioStream,
  probeDuration,
  resolveFfmpegBin,
  runCommand,
  toSubtitlesFilterPath,
} from './ffmpeg.js';
import { synthesizeScriptTimeline } from './tts.js';
import { synthesizeScriptWithClone } from './voiceClone.js';

/**
 * 烧录字幕 + 旁白进成片（Windows TTS / 本地声音克隆 / 自定义音轨）。
 */
export async function burnNarrationOntoVideo(options) {
  const {
    sourceVideo,
    script,
    outDir,
    burnSubtitles = true,
    useTts = true,
    ttsRate = 0,
    ttsVoice = '',
    voiceMode = 'tts', // tts | clone | custom
    customVoicePath = null, // 自定义音轨整段替换
    cloneRefPath = null, // 克隆参考音色
    cloneRefText = '',
    cloneNfe = 8,
    voiceGain = 1.4,
    fitCueWindow = true,
    audioMode = 'replace', // replace | mix
    videoVolume = 0.15,
    audioVolume = 1.0,
    onProgress = null,
  } = options;
  const gain = Math.max(0.5, Math.min(3, Number(voiceGain) || 1.4));
  const report = (percent, stage, message) => {
    if (typeof onProgress === 'function') {
      onProgress({ percent, stage, message });
    }
  };

  const ffmpeg = await resolveFfmpegBin('ffmpeg');
  const ffprobe = await resolveFfmpegBin('ffprobe');
  if (!ffmpeg || !ffprobe) {
    throw new Error('合成成片需要 ffmpeg（可先 npm run ffmpeg:install）');
  }

  await fs.mkdir(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const srtPath = path.join(outDir, `narration-${stamp}.srt`);
  const outMp4 = path.join(outDir, `narration-${stamp}-final.mp4`);
  const ttsPath = path.join(outDir, `narration-${stamp}-tts.wav`);

  let duration = await probeDuration(ffprobe, sourceVideo);
  if (duration <= 0.1) {
    duration = Math.max(8, Number(script?.estimatedSeconds) || 8);
  }
  const cues = parseCues(script, duration);
  await fs.writeFile(srtPath, cuesToSrt(cues), 'utf8');

  let voiceFile = null;
  let usedVoice = null;
  if (voiceMode === 'custom' && customVoicePath) {
    report(58, 'voice', '使用自定义音轨…');
    voiceFile = customVoicePath;
    usedVoice = 'custom-upload';
  } else if (voiceMode === 'clone') {
    report(55, 'clone', '加载本地克隆模型…');
    const cloned = await synthesizeScriptWithClone(script, sourceVideo, ttsPath, {
      refAudio: cloneRefPath,
      refText: cloneRefText,
      nfe: cloneNfe,
      fitCueWindow,
      voiceGain: gain,
      onProgress: (p) => {
        if (!p) return;
        // 克隆占成片进度的约 55%→88%
        const local = Number(p.percent);
        const mapped = Number.isFinite(local)
          ? 55 + Math.round((Math.max(0, Math.min(100, local)) / 100) * 33)
          : 60;
        report(mapped, p.stage || 'clone', p.message || '本地克隆配音中…');
      },
    });
    voiceFile = ttsPath;
    usedVoice = cloned.engine || 'f5-tts-local';
  } else if (useTts || voiceMode === 'tts') {
    report(58, 'tts', 'Windows TTS 念稿中…');
    const tts = await synthesizeScriptTimeline(script, sourceVideo, ttsPath, {
      rate: ttsRate,
      voiceName: ttsVoice,
    });
    voiceFile = ttsPath;
    usedVoice = tts.voiceName || ttsVoice || 'auto-zh';
  }

  const doSubs = burnSubtitles;
  const doVoice = Boolean(voiceFile);
  if (!doSubs && !doVoice) {
    // 无字幕无旁白：直接复制
    await fs.copyFile(sourceVideo, outMp4);
    return {
      videoFile: path.basename(outMp4),
      srtFile: path.basename(srtPath),
      audioMode: 'keep',
      voice: usedVoice,
    };
  }

  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourceVideo];
  if (doVoice) {
    args.push('-stream_loop', '-1', '-i', voiceFile);
  }

  if (doSubs) {
    const subPath = toSubtitlesFilterPath(srtPath);
    const style =
      "FontName=Microsoft YaHei,Fontsize=20,PrimaryColour=&H00FFFFFF&,OutlineColour=&H80000000&,BorderStyle=3,Outline=2,Shadow=0,MarginV=28";
    args.push('-vf', `subtitles='${subPath}':force_style='${style}'`);
  }

  let usedAudioMode = 'keep';
  const originalHasAudio = await hasAudioStream(ffprobe, sourceVideo);

  if (!doVoice) {
    if (doSubs) {
      args.push('-c:a', 'copy', '-c:v', 'libx264', '-preset', 'veryfast');
    }
  } else if (audioMode === 'mix' && originalHasAudio) {
    usedAudioMode = 'mix';
    const vv = clamp01(videoVolume);
    const av = clamp01(audioVolume) * gain;
    args.push(
      '-filter_complex',
      `[0:a]volume=${vv.toFixed(3)}[a0];[1:a]dynaudnorm=f=75:g=15,volume=${av.toFixed(3)},alimiter=limit=0.95[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
      '-map',
      '0:v:0',
      '-map',
      '[aout]',
      '-c:v',
      doSubs ? 'libx264' : 'copy',
      ...(doSubs ? ['-preset', 'veryfast'] : []),
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-shortest'
    );
  } else {
    usedAudioMode = originalHasAudio ? 'replace' : 'replace(no-original)';
    args.push(
      '-filter_complex',
      `[1:a]dynaudnorm=f=75:g=15,volume=${gain.toFixed(3)},alimiter=limit=0.95[aout]`,
      '-map',
      '0:v:0',
      '-map',
      '[aout]',
      '-c:v',
      doSubs ? 'libx264' : 'copy',
      ...(doSubs ? ['-preset', 'veryfast'] : []),
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-shortest'
    );
  }

  report(90, 'mux', doSubs ? '正在烧录字幕并合成成片…' : '正在合成成片…');
  args.push(outMp4);
  await runCommand(ffmpeg, args, 900_000);
  report(97, 'mux', '成片写入完成…');

  const st = await fs.stat(outMp4);
  if (!st.size) {
    throw new Error('成片输出为空');
  }

  return {
    videoFile: path.basename(outMp4),
    srtFile: path.basename(srtPath),
    ttsFile: usedVoice && usedVoice !== 'custom-upload' ? path.basename(ttsPath) : undefined,
    audioMode: usedAudioMode,
    voice: usedVoice,
  };
}

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(1, n);
}
