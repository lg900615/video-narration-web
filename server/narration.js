const SYSTEM = `你是视频口播编导。根据用户给的主题或视频内容摘要，写一段可直接录口播的解说稿。
要求：
- 口语化、节奏清晰；稿长覆盖用户给出的视频时长（若未给时长，按内容需要写，可不限 60 秒）
- segments 必须按时间分段，每行一段，格式如：【0-3s】钩子内容；时间轴要覆盖到接近视频结尾
- 长视频可多分段，不要挤成一小段；不要写成小作文；少用书面语
- 只返回一个 JSON 对象，字段：
  title（15 字以内短标题）,
  hook（开头钩子）,
  segments（分段口播，换行分隔）,
  cta（结尾行动号召）,
  estimatedSeconds（整数秒，应接近目标视频时长）,
  styleTag（如 抖音干货 / B站科普）`;

/**
 * @param {string} userBrief
 * @param {{ apiKey: string, baseUrl: string, chatModel: string }} cfg
 */
export async function generateNarration(userBrief, cfg) {
  return chatJson(SYSTEM, userBrief, cfg);
}

/**
 * 把自定义旁白转写文本整理成结构化解说稿（用于字幕，音轨仍用上传音频）。
 */
export async function generateNarrationFromTranscript(transcript, videoDuration, notes, cfg) {
  const system = `你是视频口播编导。用户给了一段「已录制旁白」的语音转写文本。
请整理成可上字幕的解说稿 JSON，尽量忠实转写内容，不要另起炉灶重写无关文案。
要求：
- segments 按时间分段，格式【0-3s】…；时间轴覆盖到约 ${Math.max(1, Math.round(videoDuration || 30))} 秒
- 口语化；可轻微顺句，但不改变原意
- 只返回 JSON：title, hook, segments, cta, estimatedSeconds, styleTag`;

  const user = [
    videoDuration > 0 ? `视频/音频约 ${videoDuration.toFixed(1)} 秒。` : '',
    notes ? `用户补充：\n${notes}` : '',
    '旁白转写原文：',
    transcript,
  ]
    .filter(Boolean)
    .join('\n\n');

  return chatJson(system, user, cfg);
}

async function chatJson(system, userBrief, cfg) {
  const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: cfg.chatModel,
      temperature: 0.7,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userBrief },
      ],
    }),
  });

  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`写稿失败 HTTP ${res.status}: ${raw.slice(0, 400)}`);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('模型返回非 JSON');
  }

  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('模型未返回解说内容');
  }

  return normalizeScript(parseScriptJson(content));
}

function parseScriptJson(content) {
  const text = String(content).trim();
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) {
      throw new Error('无法解析解说 JSON');
    }
    return JSON.parse(m[0]);
  }
}

function normalizeScript(raw) {
  const script = {
    title: String(raw?.title || '未命名解说').trim(),
    hook: String(raw?.hook || '').trim(),
    segments: String(raw?.segments || '').trim(),
    cta: String(raw?.cta || '').trim(),
    estimatedSeconds: Number.isFinite(Number(raw?.estimatedSeconds))
      ? Math.max(1, Math.round(Number(raw.estimatedSeconds)))
      : 30,
    styleTag: String(raw?.styleTag || '短视频口播').trim(),
  };
  const body = `${script.hook}\n${script.segments}\n${script.cta}`.replace(/\s+/g, '');
  if (body.length < 8) {
    throw new Error(
      '解说文案为空。若使用「自定义录音转写」：请上传清晰中文口播（不要用音效/纯音乐）；也可改用 Windows TTS 让 AI 写稿并朗读。'
    );
  }
  return script;
}
