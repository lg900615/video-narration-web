import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseCues } from './cues.js';
import { probeDuration, resolveFfmpegBin, runCommand } from './ffmpeg.js';

/**
 * 列出本机已安装的 Windows SAPI 语音。
 * @returns {Promise<Array<{ name: string, culture: string, gender: string, age: string, description: string }>>}
 */
export async function listInstalledVoices() {
  if (process.platform !== 'win32') {
    return [];
  }
  const script = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $list = @()
  foreach ($v in $synth.GetInstalledVoices()) {
    if (-not $v.Enabled) { continue }
    $i = $v.VoiceInfo
    $list += [pscustomobject]@{
      name = $i.Name
      culture = $i.Culture.Name
      gender = [string]$i.Gender
      age = [string]$i.Age
      description = $i.Description
    }
  }
  $list | ConvertTo-Json -Compress -Depth 3
} finally {
  $synth.Dispose()
}
`;
  const raw = String(await runPowerShell(script, 30_000)).trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/**
 * Windows SAPI TTS：按解说时间轴合成旁白 wav。
 * @param {object} [opts]
 * @param {number} [opts.rate]
 * @param {string} [opts.voiceName] 指定语音名称；空则优先中文
 */
export async function synthesizeScriptTimeline(script, videoPath, outWav, opts = {}) {
  if (process.platform !== 'win32') {
    throw new Error('本地 TTS 目前仅支持 Windows（System.Speech）');
  }
  const rate = opts.rate ?? 0;
  const voiceName = String(opts.voiceName || '').trim();

  const ffmpeg = await resolveFfmpegBin('ffmpeg');
  const ffprobe = await resolveFfmpegBin('ffprobe');
  if (!ffmpeg || !ffprobe) {
    throw new Error('TTS 时间轴混音需要 ffmpeg');
  }

  let duration = await probeDuration(ffprobe, videoPath);
  if (duration <= 0.1) {
    duration = Math.max(8, Number(script?.estimatedSeconds) || 8);
  }

  const cues = parseCues(script, duration);
  if (!cues.length) {
    throw new Error('解说稿没有可朗读的句子');
  }

  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'koubotai-tts-'));
  try {
    const segments = [];
    for (let i = 0; i < cues.length; i++) {
      const seg = path.join(work, `seg-${String(i).padStart(2, '0')}.wav`);
      await speakToWav(cues[i].text, seg, rate, voiceName);
      segments.push(seg);
    }
    await fs.mkdir(path.dirname(outWav), { recursive: true });
    await mixTimeline(ffmpeg, segments, cues, duration, outWav);
    return { wavPath: outWav, duration, cueCount: cues.length, voiceName: voiceName || 'auto-zh' };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

async function speakToWav(text, outWav, rate, voiceName) {
  const clamped = Math.max(-10, Math.min(10, Number(rate) || 0));
  const textFile = path.join(
    os.tmpdir(),
    `koubotai-tts-text-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`
  );
  await fs.writeFile(textFile, String(text).trim(), 'utf8');
  try {
    await fs.rm(outWav, { force: true });
    const textPath = textFile.replace(/'/g, "''");
    const wavPath = outWav.replace(/'/g, "''");
    const voiceLiteral = voiceName.replace(/'/g, "''");
    const selectBlock = voiceName
      ? `
  try {
    $synth.SelectVoice('${voiceLiteral}')
  } catch {
    Write-Error ("SelectVoice failed: " + $_.Exception.Message)
    exit 3
  }
`
      : `
  $picked = $false
  foreach ($v in $synth.GetInstalledVoices()) {
    if ($v.Enabled -and $v.VoiceInfo.Culture.Name -like 'zh*') {
      $synth.SelectVoice($v.VoiceInfo.Name)
      $picked = $true
      break
    }
  }
  if (-not $picked) {
    Write-Error 'No Chinese SAPI voice installed.'
    exit 2
  }
`;

    const script = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
${selectBlock}
  $synth.Rate = ${clamped}
  $synth.SetOutputToWaveFile('${wavPath}')
  $text = [System.IO.File]::ReadAllText('${textPath}', [System.Text.Encoding]::UTF8)
  if ([string]::IsNullOrWhiteSpace($text)) { throw 'empty text' }
  $synth.Speak($text)
} finally {
  $synth.Dispose()
}
`;
    await runPowerShell(script, 600_000);
    const st = await fs.stat(outWav);
    if (!st.size) {
      throw new Error('Windows TTS 未写出音频，请安装中文语音包或更换语音');
    }
  } finally {
    await fs.rm(textFile, { force: true }).catch(() => {});
  }
}

function runPowerShell(command, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { windowsHide: true }
    );
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Windows TTS 超时'));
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
      else reject(new Error(`Windows TTS 失败: ${out.slice(0, 400) || `exit ${code}`}`));
    });
  });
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
  await runCommand(ffmpeg, args, 120_000);
}
