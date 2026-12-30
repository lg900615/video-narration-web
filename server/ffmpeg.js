import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function resolveFfmpegBin(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [
    process.env[`${name.toUpperCase()}_PATH`],
    process.env.FFMPEG_HOME ? path.join(process.env.FFMPEG_HOME, 'bin', exe) : null,
    path.join(PROJECT_ROOT, 'tools', 'ffmpeg', 'bin', exe),
    path.join(process.env.USERPROFILE || '', 'tools', 'ffmpeg', 'bin', exe),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // next
    }
  }
  try {
    await runCommand(process.platform === 'win32' ? 'where' : 'which', [name]);
    return name;
  } catch {
    return null;
  }
}

export async function probeDuration(ffprobe, mediaPath) {
  const out = await runCommand(ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    mediaPath,
  ]);
  const n = Number(String(out).trim().split(/\r?\n/)[0]);
  return Number.isFinite(n) && n > 0 ? n : -1;
}

export async function hasAudioStream(ffprobe, mediaPath) {
  try {
    const out = await runCommand(ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'a',
      '-show_entries',
      'stream=index',
      '-of',
      'csv=p=0',
      mediaPath,
    ]);
    return String(out).trim().length > 0;
  } catch {
    return false;
  }
}

export function runCommand(cmd, args, timeoutMs = 600_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${cmd} 超时`));
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(new Error(`${cmd} 失败: ${(stderr || stdout).slice(0, 500)}`));
      }
    });
  });
}

/** ffmpeg subtitles 滤镜路径：Windows 盘符与反斜杠转义 */
export function toSubtitlesFilterPath(filePath) {
  return path
    .resolve(filePath)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}
