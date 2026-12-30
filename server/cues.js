const TIME_LINE =
  /^【\s*(\d+(?:\.\d+)?)\s*[-–—~～到至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*】\s*(.*)$/i;

/**
 * @typedef {{ startSec: number, endSec: number, text: string }} Cue
 */

/**
 * @param {{ hook?: string, segments?: string, cta?: string }} script
 * @param {number} videoDuration
 * @returns {Cue[]}
 */
export function parseCues(script, videoDuration) {
  /** @type {Cue[]} */
  const cues = [];
  const segments = script?.segments;
  if (segments && String(segments).trim()) {
    for (const line of String(segments).split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const m = trimmed.match(TIME_LINE);
      if (m) {
        let start = Number(m[1]);
        let end = Number(m[2]);
        const text = (m[3] || '').trim();
        if (end <= start) end = start + 2;
        if (text) cues.push({ startSec: start, endSec: end, text });
      } else if (!trimmed.startsWith('【')) {
        cues.push({ startSec: -1, endSec: -1, text: trimmed });
      }
    }
  }

  const needDistribute = cues.length === 0 || cues.some((c) => c.startSec < 0);
  if (needDistribute) {
    const texts = [];
    if (script?.hook?.trim()) texts.push(script.hook.trim());
    for (const c of cues) {
      if (c.text?.trim()) texts.push(c.text.trim());
    }
    if (script?.cta?.trim()) texts.push(script.cta.trim());
    if (texts.length === 0) texts.push('短视频解说');

    const dur = Math.max(videoDuration > 0.1 ? videoDuration : 15, texts.length * 2);
    const slice = dur / texts.length;
    return texts.map((text, i) => ({
      startSec: i * slice,
      endSec: Math.min(dur, (i + 1) * slice),
      text,
    }));
  }

  return cues;
}

export function cuesToSrt(cues) {
  return cues
    .map((c, i) => {
      const start = formatSrtTime(c.startSec);
      const end = formatSrtTime(Math.max(c.endSec, c.startSec + 0.8));
      return `${i + 1}\n${start} --> ${end}\n${c.text}\n`;
    })
    .join('\n');
}

function formatSrtTime(sec) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const whole = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${pad(h)}:${pad(m)}:${pad(whole)},${String(ms).padStart(3, '0')}`;
}

function pad(n) {
  return String(n).padStart(2, '0');
}
