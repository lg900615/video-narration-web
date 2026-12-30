import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { probeDuration, resolveFfmpegBin, runCommand } from './ffmpeg.js';

const CHUNK_SEC = 12;

/**
 * 把旁白音频转成文字（Windows SpeechRecognition + ffmpeg 切片）。
 * 适合中文口播录音；音效/纯音乐通常转不出有效文案。
 */
export async function transcribeAudioFile(audioPath) {
  if (process.platform !== 'win32') {
    throw new Error('音频转写目前仅支持 Windows 语音识别');
  }
  const ffmpeg = await resolveFfmpegBin('ffmpeg');
  const ffprobe = await resolveFfmpegBin('ffprobe');
  if (!ffmpeg || !ffprobe) {
    throw new Error('音频转写需要 ffmpeg');
  }

  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'koubotai-stt-'));
  try {
    const wav = path.join(work, 'full.wav');
    await runCommand(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      audioPath,
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      wav,
    ]);

    let duration = await probeDuration(ffprobe, wav);
    if (duration <= 0.1) duration = CHUNK_SEC;

    const parts = [];
    const count = Math.max(1, Math.ceil(duration / CHUNK_SEC));
    for (let i = 0; i < count; i++) {
      const start = i * CHUNK_SEC;
      const chunk = path.join(work, `chunk-${String(i).padStart(3, '0')}.wav`);
      await runCommand(ffmpeg, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        String(start),
        '-t',
        String(CHUNK_SEC),
        '-i',
        wav,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'pcm_s16le',
        chunk,
      ]);
      try {
        const st = await fs.stat(chunk);
        if (st.size < 1000) continue;
        const text = await recognizeWavChunk(chunk);
        if (text) parts.push(text);
      } catch {
        // 单片失败跳过
      }
    }

    const transcript = parts.join('').replace(/\s+/g, ' ').trim();
    if (!transcript) {
      throw new Error(
        '未能从自定义音频识别出口播文字。请上传清晰的中文口播录音（不是音效/纯音乐），并确认已安装中文语音识别：设置 → 时间和语言 → 语音。'
      );
    }
    return { transcript, duration, chunkCount: parts.length };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function recognizeWavChunk(wavPath) {
  const p = wavPath.replace(/'/g, "''");
  const script = `
Add-Type -AssemblyName System.Speech
$culture = [System.Globalization.CultureInfo]::GetCultureInfo('zh-CN')
try {
  $eng = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture)
} catch {
  $eng = New-Object System.Speech.Recognition.SpeechRecognitionEngine
}
try {
  $eng.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $eng.SetInputToWaveFile('${p}')
  $eng.InitialSilenceTimeout = [TimeSpan]::FromSeconds(2)
  $eng.BabbleTimeout = [TimeSpan]::FromSeconds(2)
  $eng.EndSilenceTimeout = [TimeSpan]::FromSeconds(1)
  $result = $eng.Recognize([TimeSpan]::FromSeconds(20))
  if ($null -ne $result -and $result.Text) {
    Write-Output $result.Text
  } else {
    Write-Output ''
  }
} finally {
  $eng.Dispose()
}
`;
  return runPowerShell(script, 60_000).then((out) => String(out || '').trim());
}

function runPowerShell(command, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { windowsHide: true }
    );
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('语音识别超时'));
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      out += d.toString();
    });
    child.stderr.on('data', (d) => {
      out += d.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`语音识别失败: ${out.slice(0, 300) || `exit ${code}`}`));
    });
  });
}
