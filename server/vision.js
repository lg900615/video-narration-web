import fs from 'node:fs/promises';

/**
 * @param {string[]} framePaths
 * @param {number} durationSec
 * @param {{ apiKey: string, baseUrl: string, visionModel: string }} cfg
 */
export async function describeFrames(framePaths, durationSec, cfg) {
  const parts = [
    {
      type: 'text',
      text: `这是一段约 ${durationSec.toFixed(1)} 秒的短视频均匀抽帧。请用中文简述画面内容、主体、场景变化和适合口播的要点（120~200 字），不要写解说稿本身。`,
    },
  ];

  for (const p of framePaths) {
    const buf = await fs.readFile(p);
    const b64 = buf.toString('base64');
    const lower = String(p).toLowerCase();
    const mime = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
    parts.push({
      type: 'image_url',
      image_url: { url: `data:${mime};base64,${b64}` },
    });
  }

  const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: cfg.visionModel,
      temperature: 0.3,
      messages: [{ role: 'user', content: parts }],
    }),
  });

  const raw = await res.text();
  if (!res.ok) {
    return [
      `抽帧 ${framePaths.length} 张，但视觉模型暂不可用（HTTP ${res.status}）。`,
      '请主要依据用户补充说明写口播；说明不足时给出可改的干货口播骨架。',
      raw.slice(0, 200),
    ].join('\n');
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return '视觉返回无法解析，请结合用户说明写口播。';
  }
  return String(data?.choices?.[0]?.message?.content || '画面信息不足，请结合用户说明写口播。').trim();
}
