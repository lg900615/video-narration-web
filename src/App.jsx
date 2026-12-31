import { useEffect, useMemo, useState } from 'react';
import './App.css';

const DEFAULT_TOPIC = '';
const STORAGE_KEY = 'koubotai.settings.v1';

const FALLBACK_CHAT = [
  { id: 'deepseek-chat', label: 'DeepSeek Chat' },
  { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
];
const FALLBACK_VISION = [
  { id: 'deepseek-chat', label: 'DeepSeek Chat（多模态若可用）' },
  { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
];

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function maskKey(key) {
  const k = String(key || '');
  if (k.length < 10) return k ? '••••' : '';
  return `${k.slice(0, 6)}…${k.slice(-4)}`;
}

/** 开发时页面在 5173、API 在 5174：长请求直连 API，避免 Vite 代理 502。 */
function apiUrl(path) {
  const p = path.startsWith('/') ? path : `/${path}`;
  if (typeof window === 'undefined') return p;
  const { protocol, hostname, port } = window.location;
  if (port === '5173' || port === '4173') {
    return `${protocol}//${hostname}:5174${p}`;
  }
  return p;
}

async function readJsonResponse(res) {
  const text = await res.text();
  if (!text.trim()) {
    if (res.status === 502 || res.status === 504) {
      throw new Error(
        `请求失败 HTTP ${res.status}（空响应）。API 可能已重启或崩溃：请确认终端里 api 仍在跑，然后重新生成；生成过程中不要改 server 代码、不要重启 npm run dev。`
      );
    }
    throw new Error(
      res.ok
        ? '服务返回空响应。请确认 API（5174）仍在运行；本地克隆很慢时勿刷新页面。'
        : `请求失败 HTTP ${res.status}（空响应）。常见原因：API 未启动、代理超时、或生成过程中服务崩溃。`
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      `服务返回了无法解析的内容（HTTP ${res.status}）：${text.slice(0, 200)}`
    );
  }
}

function startProgressPoll(jobId, setProgress) {
  let stopped = false;
  let timer = null;
  const tick = async () => {
    if (stopped) return;
    try {
      const res = await fetch(apiUrl(`/api/narration/progress/${encodeURIComponent(jobId)}`));
      if (res.ok) {
        const data = await res.json();
        if (!stopped && data && typeof data.percent === 'number') {
          setProgress({
            percent: data.percent,
            message: data.message || '',
            stage: data.stage || '',
          });
        }
      }
    } catch {
      // 轮询失败不打断主请求
    }
    if (!stopped) timer = setTimeout(tick, 1000);
  };
  timer = setTimeout(tick, 400);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

export default function App() {
  const saved = useMemo(() => loadSettings(), []);
  const [mode, setMode] = useState('topic');
  const [topic, setTopic] = useState(DEFAULT_TOPIC);
  const [notes, setNotes] = useState('');
  const [videoFile, setVideoFile] = useState(null);
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [useTts, setUseTts] = useState(true);
  const [ttsRate, setTtsRate] = useState(0);
  const [audioMode, setAudioMode] = useState('replace');
  const [voiceSource, setVoiceSource] = useState(saved.voiceSource || 'tts');
  const [ttsVoice, setTtsVoice] = useState(saved.ttsVoice || '');
  const [voiceAudioFile, setVoiceAudioFile] = useState(null);
  const [cloneRefFile, setCloneRefFile] = useState(null);
  const [cloneRefText, setCloneRefText] = useState(saved.cloneRefText || '');
  const [cloneNfe, setCloneNfe] = useState(
    [4, 8, 16].includes(Number(saved.cloneNfe)) ? Number(saved.cloneNfe) : 8
  );
  const [voiceGain, setVoiceGain] = useState(() => {
    const g = Number(saved.voiceGain);
    return Number.isFinite(g) && g >= 0.5 && g <= 3 ? g : 1.4;
  });
  const [fitCueWindow, setFitCueWindow] = useState(saved.fitCueWindow !== false);
  const [voiceCloneReady, setVoiceCloneReady] = useState(false);
  const [transcribeCustomVoice, setTranscribeCustomVoice] = useState(
    saved.transcribeCustomVoice === true
  );
  const [voices, setVoices] = useState([]);
  const [voicesHint, setVoicesHint] = useState('');
  const [maxFrames, setMaxFrames] = useState(
    Number(saved.maxFrames) > 0 ? Number(saved.maxFrames) : 6
  );
  const [frameStrategy, setFrameStrategy] = useState(saved.frameStrategy || 'even');
  const [frameIntervalSec, setFrameIntervalSec] = useState(
    Number(saved.frameIntervalSec) > 0 ? Number(saved.frameIntervalSec) : 5
  );
  const [enableVision, setEnableVision] = useState(saved.enableVision !== false);
  const [skipExtract, setSkipExtract] = useState(saved.skipExtract === true);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [health, setHealth] = useState(null);
  const [showSettings, setShowSettings] = useState(false);

  const [apiKey, setApiKey] = useState(saved.apiKey || '');
  const [baseUrl, setBaseUrl] = useState(saved.baseUrl || '');
  const [chatModel, setChatModel] = useState(saved.chatModel || '');
  const [visionModel, setVisionModel] = useState(saved.visionModel || '');
  const [customChat, setCustomChat] = useState(saved.customChat || '');
  const [customVision, setCustomVision] = useState(saved.customVision || '');
  const [chatModels, setChatModels] = useState(FALLBACK_CHAT);
  const [visionModels, setVisionModels] = useState(FALLBACK_VISION);
  const [hasEnvKey, setHasEnvKey] = useState(false);
  const [savedHint, setSavedHint] = useState('');

  useEffect(() => {
    fetch(apiUrl('/api/tts/voices'))
      .then((r) => r.json())
      .then((data) => {
        setVoices(Array.isArray(data.voices) ? data.voices : []);
        setVoicesHint(data.hint || '');
      })
      .catch(() => {
        setVoices([]);
        setVoicesHint('无法读取本机语音列表');
      });
  }, []);

  useEffect(() => {
    fetch(apiUrl('/api/config'))
      .then((r) => r.json())
      .then((cfg) => {
        setHasEnvKey(Boolean(cfg.hasEnvKey));
        setChatModels(cfg.chatModels?.length ? cfg.chatModels : FALLBACK_CHAT);
        setVisionModels(cfg.visionModels?.length ? cfg.visionModels : FALLBACK_VISION);
        if (!baseUrl) setBaseUrl(cfg.baseUrl || 'https://api.deepseek.com');
        if (!chatModel) setChatModel(cfg.chatModel || 'deepseek-chat');
        if (!visionModel) setVisionModel(cfg.visionModel || 'deepseek-chat');
        setVoiceCloneReady(Boolean(cfg.voiceCloneReady));
        setHealth({
          ok: true,
          hasDeepSeekKey: Boolean(cfg.hasEnvKey || apiKey),
          chatModel: cfg.chatModel,
          visionModel: cfg.visionModel,
          baseUrl: cfg.baseUrl,
        });
      })
      .catch(() => {
        setHealth({ ok: false, hasDeepSeekKey: Boolean(apiKey) });
        if (!baseUrl) setBaseUrl('https://api.deepseek.com');
        if (!chatModel) setChatModel('deepseek-chat');
        if (!visionModel) setVisionModel('deepseek-chat');
      });
    // 仅启动时拉默认配置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resolvedChat = chatModel === '__custom__' ? customChat.trim() : chatModel;
  const resolvedVision = visionModel === '__custom__' ? customVision.trim() : visionModel;
  const ready = Boolean(apiKey.trim() || hasEnvKey);

  function persistSettings(next) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }

  function settingsPayload(extra = {}) {
    return {
      apiKey: apiKey.trim(),
      baseUrl: baseUrl.trim().replace(/\/$/, ''),
      chatModel,
      visionModel,
      customChat: customChat.trim(),
      customVision: customVision.trim(),
      maxFrames,
      frameStrategy,
      frameIntervalSec,
      enableVision,
      skipExtract,
      voiceSource,
      ttsVoice,
      transcribeCustomVoice,
      cloneRefText,
      cloneNfe,
      voiceGain,
      fitCueWindow,
      audioMode,
      ...extra,
    };
  }

  function onSaveSettings() {
    const payload = settingsPayload();
    persistSettings(payload);
    setSavedHint('已保存到本机浏览器');
    setTimeout(() => setSavedHint(''), 2000);
    setHealth((h) => ({
      ...(h || {}),
      ok: true,
      hasDeepSeekKey: Boolean(payload.apiKey || hasEnvKey),
      chatModel: payload.chatModel === '__custom__' ? payload.customChat : payload.chatModel,
      visionModel:
        payload.visionModel === '__custom__' ? payload.customVision : payload.visionModel,
      baseUrl: payload.baseUrl,
    }));
  }

  function clientConfigFields() {
    const fields = {
      baseUrl: baseUrl.trim().replace(/\/$/, ''),
      chatModel: resolvedChat,
      visionModel: resolvedVision,
    };
    if (apiKey.trim()) fields.apiKey = apiKey.trim();
    return fields;
  }

  function authHeaders() {
    const h = {};
    if (apiKey.trim()) h['X-Api-Key'] = apiKey.trim();
    return h;
  }

  async function onGenerate() {
    setError('');
    setResult(null);
    setProgress(null);
    if (!ready) {
      setError('请先在「模型与 Key」中填写 API Key，或配置服务端 .env');
      setShowSettings(true);
      return;
    }
    if (!resolvedChat) {
      setError('请选择或填写写稿模型');
      setShowSettings(true);
      return;
    }
    const jobId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setLoading(true);
    setProgress({ percent: 2, message: '已提交任务…', stage: 'queued' });
    const stopPoll = startProgressPoll(jobId, setProgress);
    try {
      const cfg = clientConfigFields();
      let res;
      if (mode === 'topic') {
        res = await fetch(apiUrl('/api/narration/topic'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ topic, jobId, ...cfg }),
        });
      } else {
        if (!videoFile && !notes.trim()) {
          throw new Error('请上传短视频，或至少填写视频内容说明');
        }
        const form = new FormData();
        if (videoFile) form.append('video', videoFile);
        if (notes.trim()) form.append('notes', notes.trim());
        if (voiceSource === 'custom' && !voiceAudioFile) {
          throw new Error('已选自定义音轨，请先上传音频文件');
        }
        if (voiceSource === 'clone' && !cloneRefFile) {
          throw new Error('已选「我的声音」，请上传 8~15 秒清晰口播参考录音');
        }
        if (voiceSource === 'clone' && !voiceCloneReady) {
          throw new Error('本地声音克隆未安装，请先在项目目录运行 npm run voice-clone:install');
        }
        form.append('jobId', jobId);
        form.append('burnSubtitles', String(burnSubtitles));
        form.append('useTts', String(useTts));
        form.append('ttsRate', String(ttsRate));
        form.append('ttsVoice', ttsVoice);
        form.append('voiceSource', voiceSource);
        form.append('transcribeCustomVoice', String(transcribeCustomVoice));
        form.append('cloneRefText', cloneRefText);
        form.append('cloneNfe', String(cloneNfe));
        form.append('voiceGain', String(voiceGain));
        form.append('fitCueWindow', String(fitCueWindow));
        form.append('audioMode', audioMode);
        form.append('maxFrames', String(maxFrames));
        form.append('frameStrategy', frameStrategy);
        form.append('frameIntervalSec', String(frameIntervalSec));
        form.append('enableVision', String(enableVision));
        form.append('skipExtract', String(skipExtract));
        if (voiceSource === 'custom' && voiceAudioFile) {
          form.append('voiceAudio', voiceAudioFile);
        }
        if (voiceSource === 'clone' && cloneRefFile) {
          form.append('cloneRef', cloneRefFile);
        }
        persistSettings(settingsPayload({ apiKey: apiKey.trim() }));
        Object.entries(cfg).forEach(([k, v]) => {
          if (v) form.append(k, v);
        });
        res = await fetch(apiUrl('/api/narration/video'), {
          method: 'POST',
          headers: { ...authHeaders() },
          body: form,
        });
      }
      const data = await readJsonResponse(res);
      if (!res.ok || data.error) {
        throw new Error(
          (data.error || `请求失败 HTTP ${res.status}`) +
            (data.hint ? `\n${data.hint}` : '')
        );
      }
      setProgress({ percent: 100, message: '完成', stage: 'done' });
      setResult(data);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      stopPoll();
      setLoading(false);
    }
  }

  function copyScript() {
    if (!result?.script) return;
    const s = result.script;
    const text = [
      `标题：${s.title}`,
      `风格：${s.styleTag} · 约 ${s.estimatedSeconds}s`,
      '',
      '钩子：',
      s.hook,
      '',
      '分段口播：',
      s.segments,
      '',
      'CTA：',
      s.cta,
    ].join('\n');
    navigator.clipboard.writeText(text);
  }

  const script = result?.script;

  return (
    <div className="app">
      <header className="hero">
        <div className="hero-row">
          <h1 className="brand">
            口播<span>台</span>
          </h1>
          <button
            type="button"
            className="ghost settings-btn"
            onClick={() => setShowSettings((v) => !v)}
          >
            {showSettings ? '收起设置' : '模型与 Key'}
          </button>
        </div>
        <p className="tagline">
          网页版视频解说：按主题写口播，或上传视频抽帧理解后再出稿。
          输出带时间轴的分段台词，并可自动配音烧录成片。不限制视频时长。
        </p>
        <p className="status">
          <span className={`dot ${ready ? 'ok' : ''}`} />
          {ready
            ? `就绪 · 写稿 ${resolvedChat || '—'} · ${
                apiKey.trim() ? `页面 Key ${maskKey(apiKey)}` : '使用服务端 .env Key'
              }`
            : '未配置 API Key：点右上角「模型与 Key」填写'}
        </p>
      </header>

      {showSettings ? (
        <section className="panel settings-panel">
          <h2>模型与 Key</h2>
          <p className="hint">
            Key 只保存在本机浏览器 localStorage，请求时发给本机 API；也可继续用项目
            .env 的 DEEPSEEK_API_KEY（页面留空则走服务端）。
          </p>

          <label htmlFor="apiKey">API Key</label>
          <input
            id="apiKey"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={hasEnvKey ? '可选：覆盖 .env 中的 Key' : 'sk-…'}
          />

          <label htmlFor="baseUrl">Base URL</label>
          <input
            id="baseUrl"
            type="url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.deepseek.com"
          />

          <div className="settings-grid">
            <div>
              <label htmlFor="chatModel">写稿模型</label>
              <select
                id="chatModel"
                value={
                  chatModels.some((m) => m.id === chatModel) || chatModel === '__custom__'
                    ? chatModel
                    : '__custom__'
                }
                onChange={(e) => {
                  const v = e.target.value;
                  setChatModel(v);
                  if (v !== '__custom__') setCustomChat('');
                }}
              >
                {chatModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                <option value="__custom__">自定义…</option>
              </select>
              {(chatModel === '__custom__' ||
                !chatModels.some((m) => m.id === chatModel)) && (
                <input
                  className="mt"
                  value={customChat || (chatModel !== '__custom__' ? chatModel : '')}
                  onChange={(e) => {
                    setChatModel('__custom__');
                    setCustomChat(e.target.value);
                  }}
                  placeholder="例如 deepseek-chat"
                />
              )}
            </div>
            <div>
              <label htmlFor="visionModel">识图模型（视频模式）</label>
              <select
                id="visionModel"
                value={
                  visionModels.some((m) => m.id === visionModel) ||
                  visionModel === '__custom__'
                    ? visionModel
                    : '__custom__'
                }
                onChange={(e) => {
                  const v = e.target.value;
                  setVisionModel(v);
                  if (v !== '__custom__') setCustomVision('');
                }}
              >
                {visionModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                <option value="__custom__">自定义…</option>
              </select>
              {(visionModel === '__custom__' ||
                !visionModels.some((m) => m.id === visionModel)) && (
                <input
                  className="mt"
                  value={customVision || (visionModel !== '__custom__' ? visionModel : '')}
                  onChange={(e) => {
                    setVisionModel('__custom__');
                    setCustomVision(e.target.value);
                  }}
                  placeholder="例如 deepseek-chat"
                />
              )}
            </div>
          </div>

          <div className="actions">
            <button type="button" className="primary" onClick={onSaveSettings}>
              保存设置
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setApiKey('');
                persistSettings(settingsPayload({ apiKey: '' }));
                setSavedHint('已清除页面 Key');
                setTimeout(() => setSavedHint(''), 2000);
              }}
            >
              清除页面 Key
            </button>
            {savedHint ? <span className="hint inline-hint">{savedHint}</span> : null}
          </div>
        </section>
      ) : null}

      <div className="layout">
        <section className="panel">
          <h2>输入</h2>
          <div className="modes">
            <button
              type="button"
              className={mode === 'topic' ? 'active' : ''}
              onClick={() => setMode('topic')}
            >
              按主题
            </button>
            <button
              type="button"
              className={mode === 'video' ? 'active' : ''}
              onClick={() => setMode('video')}
            >
              上传视频
            </button>
          </div>

          {mode === 'topic' ? (
            <>
              <label htmlFor="topic">主题 / 受众 / 时长感觉</label>
              <textarea
                id="topic"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="例如：给新手讲清楚向量数据库为什么重要"
              />
            </>
          ) : (
            <>
              <label htmlFor="video">上传视频（不限时长 / 体积）</label>
              <input
                id="video"
                type="file"
                accept="video/mp4,video/webm,video/quicktime,video/*"
                onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
              />
              <p className="hint">
                {videoFile
                  ? `已选：${videoFile.name}（${Math.round(videoFile.size / 1024)} KB）`
                  : '未选择文件。本机有 ffmpeg 时会抽帧；没有也可只靠下方说明出稿。'}
              </p>

              <h3 className="subhead">抽帧配置</h3>
              <div className="checks">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!skipExtract}
                    onChange={(e) => setSkipExtract(!e.target.checked)}
                  />
                  启用抽帧
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={enableVision}
                    disabled={skipExtract}
                    onChange={(e) => setEnableVision(e.target.checked)}
                  />
                  送识图模型看帧
                </label>
              </div>
              {!skipExtract ? (
                <div className="settings-grid compact">
                  <div>
                    <label htmlFor="maxFrames">最多抽帧数（1～24）</label>
                    <input
                      id="maxFrames"
                      type="number"
                      min={1}
                      max={24}
                      step={1}
                      value={maxFrames}
                      onChange={(e) =>
                        setMaxFrames(
                          Math.max(1, Math.min(24, Number(e.target.value) || 6))
                        )
                      }
                    />
                  </div>
                  <div>
                    <label htmlFor="frameStrategy">抽帧策略</label>
                    <select
                      id="frameStrategy"
                      value={frameStrategy}
                      onChange={(e) => setFrameStrategy(e.target.value)}
                    >
                      <option value="even">均匀分布</option>
                      <option value="interval">固定间隔</option>
                    </select>
                  </div>
                  {frameStrategy === 'interval' ? (
                    <div>
                      <label htmlFor="frameIntervalSec">间隔秒数</label>
                      <input
                        id="frameIntervalSec"
                        type="number"
                        min={0.5}
                        max={600}
                        step={0.5}
                        value={frameIntervalSec}
                        onChange={(e) =>
                          setFrameIntervalSec(Math.max(0.5, Number(e.target.value) || 5))
                        }
                      />
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="hint">已跳过抽帧，请尽量填写下方内容说明。</p>
              )}

              <label htmlFor="notes">视频内容说明（可选，强烈建议）</label>
              <textarea
                id="notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="画面在讲什么、你想强调的卖点、目标平台…"
              />
              <div className="checks">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={burnSubtitles}
                    onChange={(e) => setBurnSubtitles(e.target.checked)}
                  />
                  烧录字幕到画面
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={useTts || voiceSource === 'custom' || voiceSource === 'clone'}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setUseTts(on);
                      if (!on) setVoiceSource('tts');
                    }}
                  />
                  叠加旁白音轨
                </label>
              </div>

              {(useTts || voiceSource === 'custom' || voiceSource === 'clone') ? (
                <>
                  <h3 className="subhead">声音</h3>
                  <div className="modes voice-modes">
                    <button
                      type="button"
                      className={voiceSource === 'tts' ? 'active' : ''}
                      onClick={() => {
                        setVoiceSource('tts');
                        setUseTts(true);
                      }}
                    >
                      Windows TTS
                    </button>
                    <button
                      type="button"
                      className={voiceSource === 'clone' ? 'active' : ''}
                      onClick={() => {
                        setVoiceSource('clone');
                        setUseTts(true);
                      }}
                    >
                      我的声音
                    </button>
                    <button
                      type="button"
                      className={voiceSource === 'custom' ? 'active' : ''}
                      onClick={() => {
                        setVoiceSource('custom');
                        setUseTts(true);
                        setTranscribeCustomVoice(false);
                      }}
                    >
                      自定义音轨
                    </button>
                  </div>

                  {voiceSource === 'clone' ? (
                    <>
                      <p className="hint">
                        {voiceCloneReady
                          ? '本地 F5-TTS：CPU 很慢（整段旁白可能要 1~数小时）。音质依赖参考录音：请用安静环境、人声清晰、8~15 秒口播，并尽量手填参考文案；旁白用法请选「替换原声」。'
                          : '尚未安装本地克隆引擎。请先 npm run voice-clone:install，再 npm run voice-clone:prefetch'}
                      </p>
                      <label htmlFor="cloneRef">参考录音（8~15 秒清晰口播，不要音效）</label>
                      <input
                        id="cloneRef"
                        type="file"
                        accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
                        onChange={(e) => setCloneRefFile(e.target.files?.[0] || null)}
                      />
                      <p className="hint">
                        {cloneRefFile
                          ? `已选参考：${cloneRefFile.name}`
                          : '录音内容最好是正常说话；可在下方填写参考文案提高相似度。'}
                      </p>
                      <label htmlFor="cloneRefText">参考录音文案（可留空，自动用本机转写）</label>
                      <textarea
                        id="cloneRefText"
                        rows={2}
                        value={cloneRefText}
                        onChange={(e) => setCloneRefText(e.target.value)}
                        placeholder="建议填写录音原话，效果更稳；留空则用 Windows 语音识别转写"
                      />
                      <p className="hint">
                        不是填要生成的旁白稿。这里只描述「参考录音里说了什么」，用来提取你的音色；旁白稿仍由 AI
                        按视频生成。
                      </p>
                      <div className="settings-grid compact">
                        <div>
                          <label htmlFor="cloneNfe">克隆音质（采样步）</label>
                          <select
                            id="cloneNfe"
                            value={cloneNfe}
                            onChange={(e) => setCloneNfe(Number(e.target.value) || 8)}
                          >
                            <option value={4}>更快 · 4（更糊）</option>
                            <option value={8}>标准 · 8（推荐）</option>
                            <option value={16}>更清晰 · 16（更慢）</option>
                          </select>
                          <p className="hint">步数越高越清晰，CPU 越慢。</p>
                        </div>
                        <div>
                          <label htmlFor="voiceGainClone">旁白响度</label>
                          <select
                            id="voiceGainClone"
                            value={String(voiceGain)}
                            onChange={(e) => setVoiceGain(Number(e.target.value) || 1.4)}
                          >
                            <option value="1">正常 · 1.0</option>
                            <option value="1.4">偏响 · 1.4（推荐）</option>
                            <option value="2">很响 · 2.0</option>
                            <option value="2.5">最大 · 2.5</option>
                          </select>
                          <p className="hint">成片里旁白音量倍率。</p>
                        </div>
                      </div>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={fitCueWindow}
                          onChange={(e) => setFitCueWindow(e.target.checked)}
                        />
                        防叠句：句长超出时间窗时略加速并裁进窗口（更清楚，语速可能稍快）
                      </label>
                    </>
                  ) : null}

                  {voiceSource === 'tts' ? (
                    <div className="settings-grid compact">
                      <div>
                        <label htmlFor="ttsVoice">系统语音</label>
                        <select
                          id="ttsVoice"
                          value={ttsVoice}
                          onChange={(e) => setTtsVoice(e.target.value)}
                        >
                          <option value="">自动（优先中文）</option>
                          {voices.map((v) => (
                            <option key={v.name} value={v.name}>
                              {v.name}
                              {v.culture ? ` · ${v.culture}` : ''}
                              {v.gender ? ` · ${v.gender}` : ''}
                            </option>
                          ))}
                        </select>
                        <p className="hint">
                          会按「解说稿」朗读。若要念 AI 写的口播，请用这一项，不要上传音效文件。
                        </p>
                        {voicesHint ? <p className="hint">{voicesHint}</p> : null}
                        {!voicesHint && voices.length === 0 ? (
                          <p className="hint">正在读取本机语音…或尚未安装语音包</p>
                        ) : null}
                      </div>
                      <div>
                        <label htmlFor="ttsRate">TTS 语速（-10～10）</label>
                        <input
                          id="ttsRate"
                          type="number"
                          min={-10}
                          max={10}
                          step={1}
                          value={ttsRate}
                          onChange={(e) => setTtsRate(Number(e.target.value) || 0)}
                        />
                      </div>
                    </div>
                  ) : null}

                  {voiceSource === 'custom' ? (
                    <>
                      <label htmlFor="voiceAudio">上传自定义音轨（mp3/wav/m4a…）</label>
                      <input
                        id="voiceAudio"
                        type="file"
                        accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
                        onChange={(e) => setVoiceAudioFile(e.target.files?.[0] || null)}
                      />
                      <p className="hint">
                        {voiceAudioFile
                          ? `已选：${voiceAudioFile.name}`
                          : '默认：声音用你上传的文件，解说文案/字幕仍按视频生成。'}
                      </p>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={transcribeCustomVoice}
                          onChange={(e) => setTranscribeCustomVoice(e.target.checked)}
                        />
                        改用录音转写文案（仅当你上传的是清晰中文口播时再勾）
                      </label>
                    </>
                  ) : null}

                  <div className="settings-grid compact">
                    <div>
                      <label htmlFor="audioMode">旁白用法</label>
                      <select
                        id="audioMode"
                        value={audioMode}
                        onChange={(e) => setAudioMode(e.target.value)}
                      >
                        <option value="replace">替换原声（更清晰）</option>
                        <option value="mix">混音（压低原声）</option>
                      </select>
                    </div>
                    {voiceSource !== 'clone' ? (
                      <div>
                        <label htmlFor="voiceGain">旁白响度</label>
                        <select
                          id="voiceGain"
                          value={String(voiceGain)}
                          onChange={(e) => setVoiceGain(Number(e.target.value) || 1.4)}
                        >
                          <option value="1">正常 · 1.0</option>
                          <option value="1.4">偏响 · 1.4（推荐）</option>
                          <option value="2">很响 · 2.0</option>
                          <option value="2.5">最大 · 2.5</option>
                        </select>
                      </div>
                    ) : null}
                  </div>
                </>
              ) : null}
              <p className="hint">
                Windows TTS=系统音念稿；我的声音=本地克隆你的音色念稿；自定义音轨=整段播放上传文件（不念稿）。
              </p>
            </>
          )}

          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={loading}
              onClick={onGenerate}
            >
              {loading
                ? mode === 'video' &&
                    (burnSubtitles || useTts || voiceSource === 'custom' || voiceSource === 'clone')
                  ? voiceSource === 'clone'
                    ? '写稿 + 本地克隆配音中（较慢）…'
                    : '写稿 + 配音合成中…'
                  : '生成中…'
                : mode === 'video' &&
                    (burnSubtitles || useTts || voiceSource === 'custom' || voiceSource === 'clone')
                  ? '生成解说并合成成片'
                  : '生成解说稿'}
            </button>
            {script ? (
              <button type="button" className="ghost" onClick={copyScript}>
                复制全文
              </button>
            ) : null}
          </div>
          {loading || (progress && progress.percent > 0 && progress.percent < 100) ? (
            <div
              className="progress-block"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress?.percent ?? 0}
              aria-label="生成进度"
            >
              <div className="progress-meta">
                <span>{progress?.message || '处理中…'}</span>
                <span className="progress-pct">{Math.min(100, progress?.percent ?? 0)}%</span>
              </div>
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{ width: `${Math.min(100, Math.max(2, progress?.percent ?? 2))}%` }}
                />
              </div>
            </div>
          ) : null}
          {error ? <p className="error">{error}</p> : null}
        </section>

        <section className="panel">
          <h2>解说稿</h2>
          {!script ? (
            <div className="result-empty">
              生成结果会出现在这里。
              <br />
              分段格式示例：【0-3s】先抛问题留住人
            </div>
          ) : (
            <>
              <p className="meta">
                模式={result.mode}
                {result.chatModel ? ` · 模型=${result.chatModel}` : ''}
                {result.frameCount != null ? ` · 抽帧 ${result.frameCount}` : ''}
                {result.frameConfig?.strategy
                  ? ` · 策略=${result.frameConfig.strategy}`
                  : ''}
                {result.frameConfig?.maxFrames
                  ? ` · 上限=${result.frameConfig.maxFrames}`
                  : ''}
                {result.audioMode ? ` · 音轨=${result.audioMode}` : ''}
                {result.voice ? ` · 声音=${result.voice}` : ''}
                {result.scriptSource ? ` · 文案来源=${result.scriptSource}` : ''}
                {result.useTts ? ' · TTS' : ''}
                {result.voiceSource === 'custom'
                  ? ' · 自定义音轨'
                  : result.voiceSource === 'clone'
                    ? ' · 本地声音克隆'
                    : ''}
                {result.savedFile ? ` · 已保存 ${result.savedFile}` : ''}
              </p>
              {result.videoUrl ? (
                <div className="preview-wrap">
                  <video
                    key={result.videoUrl}
                    className="preview"
                    controls
                    playsInline
                    src={`${result.videoUrl}?t=${Date.now()}`}
                  />
                  <p className="hint downloads">
                    <a href={result.videoUrl} download>
                      下载成片
                    </a>
                    {result.srtUrl ? (
                      <>
                        {' · '}
                        <a href={result.srtUrl} download>
                          下载 SRT
                        </a>
                      </>
                    ) : null}
                    {result.ttsUrl ? (
                      <>
                        {' · '}
                        <a href={result.ttsUrl} download>
                          下载 TTS 音轨
                        </a>
                      </>
                    ) : null}
                  </p>
                </div>
              ) : null}
              <div className="script-block">
                <div>
                  <p className="title-line">{script.title}</p>
                  <p className="hint">
                    {script.styleTag} · 约 {script.estimatedSeconds} 秒
                  </p>
                </div>
                {result.transcriptPreview ? (
                  <article>
                    <h3>录音识别预览</h3>
                    <pre>{result.transcriptPreview}</pre>
                  </article>
                ) : null}
                <article>
                  <h3>钩子</h3>
                  <p>{script.hook || '（空）'}</p>
                </article>
                <article>
                  <h3>分段口播</h3>
                  <pre>{script.segments || '（空）'}</pre>
                </article>
                <article>
                  <h3>CTA</h3>
                  <p>{script.cta || '（空）'}</p>
                </article>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
