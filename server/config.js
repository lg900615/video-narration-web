/** 页面可选模型 + 环境默认值；请求体可覆盖。 */

export const CHAT_MODELS = [
  { id: 'deepseek-chat', label: 'DeepSeek Chat' },
  { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
];

export const VISION_MODELS = [
  { id: 'deepseek-chat', label: 'DeepSeek Chat（多模态若可用）' },
  { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
];

export function publicDefaults() {
  return {
    baseUrl: (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, ''),
    chatModel: process.env.DEEPSEEK_CHAT_MODEL || 'deepseek-chat',
    visionModel: process.env.DEEPSEEK_VISION_MODEL || 'deepseek-chat',
    hasEnvKey: Boolean(process.env.DEEPSEEK_API_KEY),
    chatModels: CHAT_MODELS,
    visionModels: VISION_MODELS,
  };
}

/**
 * @param {object} [override]
 * @param {string} [override.apiKey]
 * @param {string} [override.baseUrl]
 * @param {string} [override.chatModel]
 * @param {string} [override.visionModel]
 */
export function resolveClientConfig(override = {}) {
  const apiKey = String(override.apiKey || process.env.DEEPSEEK_API_KEY || '').trim();
  const baseUrl = String(
    override.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'
  )
    .trim()
    .replace(/\/$/, '');
  const chatModel = String(
    override.chatModel || process.env.DEEPSEEK_CHAT_MODEL || 'deepseek-chat'
  ).trim();
  const visionModel = String(
    override.visionModel || process.env.DEEPSEEK_VISION_MODEL || 'deepseek-chat'
  ).trim();

  if (!apiKey) {
    throw new Error('未配置 API Key：请在页面设置中填写，或在 .env 写入 DEEPSEEK_API_KEY');
  }
  if (!baseUrl) {
    throw new Error('Base URL 不能为空');
  }
  if (!chatModel) {
    throw new Error('写稿模型不能为空');
  }

  return { apiKey, baseUrl, chatModel, visionModel };
}

/** 从 JSON body、multipart fields 或 Header 取出配置覆盖。 */
export function configFromRequest(req) {
  const src = req.body || {};
  const headerKey =
    req.get?.('x-api-key') ||
    (String(req.get?.('authorization') || '').match(/^Bearer\s+(.+)$/i) || [])[1];
  return {
    apiKey: src.apiKey || headerKey,
    baseUrl: src.baseUrl,
    chatModel: src.chatModel,
    visionModel: src.visionModel,
  };
}
