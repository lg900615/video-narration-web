# 安装与补充说明

从 GitHub 拉取代码后，**不能直接开箱运行**。`.env`、`ffmpeg` 二进制、声音克隆的 `.venv` / 模型体积大或含密钥，**默认不进仓库**，需在本机自行安装。

仓库地址：https://github.com/lg900615/video-narration-web

## 0. 工具与下载 / 安装地址一览

| 工具 | 是否进仓库 | 用途 | 安装方式 / 官方地址 |
|------|------------|------|---------------------|
| **Node.js**（建议 20+） | 否 | 跑前端与 API | https://nodejs.org/ |
| **npm 依赖** | 否（`node_modules`） | 项目运行时 | 项目根目录 `npm install` |
| **DeepSeek / 自定义 API** | 否（Key 在 `.env`） | 写稿 / 识图 | 控制台 https://platform.deepseek.com/ ；接口默认 `https://api.deepseek.com`；也可在页面改 Base URL + 模型名 |
| **ffmpeg / ffprobe** | 否（`tools/ffmpeg/bin/`） | 抽帧、烧字幕、混音、成片 | 项目内：`npm run ffmpeg:install`；下载源 https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip ；说明见 [tools/ffmpeg/README.md](tools/ffmpeg/README.md) |
| **Python 3.11** | 否 | 声音克隆虚拟环境 | https://www.python.org/downloads/ （安装时勾选 Add to PATH）；脚本用 `uv` 拉 3.11 |
| **uv**（Python 包工具） | 否 | 创建 venv / 装依赖 | 一般随 `python -m uv`；若无：`pip install uv` 或 https://github.com/astral-sh/uv |
| **PyTorch CPU + torchaudio** | 否（在 `.venv`） | F5-TTS 推理 | 安装脚本自动装；索引 https://download.pytorch.org/whl/cpu ；失败时回退 PyPI |
| **f5-tts** | 否（在 `.venv`） | 本地声音克隆 | `npm run voice-clone:install` → `uv pip install f5-tts`；说明见 [tools/voice-clone/README.md](tools/voice-clone/README.md) |
| **F5 / Vocos 模型权重** | 否（`tools/voice-clone/models/`） | 离线克隆 | `npm run voice-clone:prefetch`；经镜像 https://hf-mirror.com 拉取：`SWivid/F5-TTS`、`charactr/vocos-mel-24khz` |
| **Windows 中文语音包** | 系统组件 | TTS 旁白 | 设置 → 时间和语言 → 语音 |
| **Windows 语音识别** | 系统组件 | 参考录音自动转写 | 同上；也可手填参考文案，不依赖识别 |

可选环境变量（`.env`，不必进仓库）：

| 变量 | 说明 |
|------|------|
| `DEEPSEEK_API_KEY` 等 | 见 [.env.example](.env.example) |
| `CLONE_NFE` | 克隆采样步（4/8/16）；页面「克隆音质」优先 |
| `HF_ENDPOINT` | 默认 `https://hf-mirror.com`（国内拉模型） |
| `FFMPEG_HOME` | 自定义 ffmpeg 根目录（若不用项目内 `tools/ffmpeg/bin`） |
| `PORT` | API 端口，默认 `5174` |

## 1. 基础运行（必装）

环境要求：

- Windows（TTS / 本机转写依赖 Windows 能力）
- Node.js 20+（https://nodejs.org/）
- 可访问模型 API（默认 DeepSeek，或自建兼容 OpenAI 的 Base URL）

```powershell
cd <项目目录>
copy .env.example .env
# 编辑 .env，填入 DEEPSEEK_API_KEY（或页面「模型与 Key」填写）

npm install
npm run dev
```

- 前端：http://127.0.0.1:5173/
- API：http://127.0.0.1:5174/

| 脚本 | 说明 |
|------|------|
| `npm run dev` | 同时起前端 + API |
| `npm run server` | 只起 API（无 `--watch`，避免长任务被热重启打断） |
| `npm run server:watch` | 开发时自动重载 API |
| `npm run build` / `npm start` | 构建后由 Express 托管静态页 |

## 2. ffmpeg（成片 / 抽帧需要）

用途：抽帧识图、烧字幕、混音、导出成片。

仓库**不包含** `tools/ffmpeg/bin/`（单个 exe 超过 GitHub 100MB 限制）。

```powershell
npm run ffmpeg:install
```

- 下载地址：https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip  
- 安装位置：`tools/ffmpeg/bin/ffmpeg.exe`、`ffprobe.exe`

也可改用：

- 系统 PATH 中的 ffmpeg
- `%USERPROFILE%\tools\ffmpeg`
- 环境变量 `FFMPEG_HOME`

没有 ffmpeg 时：仍可只靠「主题」或「视频内容说明」出解说稿，但无法可靠抽帧与合成成片。

## 3. 本地声音克隆（可选，「我的声音」）

用途：用你的参考录音做本地 F5-TTS 配音（不走云端克隆）。

前置：已装 **Python 3.11**（https://www.python.org/downloads/），网络可访问 PyTorch 与 hf-mirror。

仓库**不包含**：

- `tools/voice-clone/.venv/`（约 1.5GB+，且绑本机路径，换电脑不可直接复制）
- `tools/voice-clone/models/`（约 2GB 量级）

```powershell
npm run voice-clone:install
npm run voice-clone:prefetch
```

`install` 会拉取：

- PyTorch CPU：https://download.pytorch.org/whl/cpu  
- 包：`f5-tts`（及依赖）

`prefetch` 会经 https://hf-mirror.com 下载到 `tools/voice-clone/models/`：

- https://huggingface.co/SWivid/F5-TTS （`F5TTS_v1_Base/model_1250000.safetensors`）
- https://huggingface.co/charactr/vocos-mel-24khz （`config.yaml`、`pytorch_model.bin`）
- 随后本地拆分 `shards_fp16/`（低内存加载）

使用注意：

- 页面选「我的声音」，上传 **8~15 秒清晰口播**参考录音（不要音效）
- 建议填写「参考录音文案」；留空则尝试本机 Windows 转写
- 可在页面配置：**克隆音质（采样步）**、**旁白响度**、**防叠句**
- **CPU 很慢**：整段旁白可能要数十分钟到数小时；建议空闲内存 **≥3GB**
- 有 NVIDIA GPU 会快很多（当前安装脚本默认 CPU 轮子）
- 生成过程中不要重启 `npm run dev`、不要改 `server/` 代码

不需要克隆时，用 **Windows TTS** 或 **自定义音轨** 即可。

## 4. Windows TTS / 语音识别

- TTS：系统需安装中文语音包（设置 → 时间和语言 → 语音）
- 参考录音自动转写：依赖本机中文语音识别；可手填参考文案跳过

## 5. 功能与依赖对照

| 能力 | 最低需要 |
|------|----------|
| 主题写稿 | Node + API Key |
| 视频写稿（只靠文字说明） | Node + API Key |
| 抽帧 + 识图写稿 | + ffmpeg + 识图模型可用 |
| 烧字幕 / 合成成片 | + ffmpeg |
| Windows TTS 旁白 | + 系统中文语音包 |
| 自定义音轨成片 | + ffmpeg + 上传音频 |
| 「我的声音」克隆 | + Python 3.11 + ffmpeg + voice-clone install/prefetch + 充足内存 |

## 6. 常见问题

**HTTP 502 / 空响应**  
多为 API（5174）中途崩溃或被重启。确认终端里 api 仍在跑；长任务期间不要热重启。

**抽 1 帧却有多句配音**  
抽帧数只影响识图参考；配音句数按解说时间轴分段，主要由**视频时长**决定。

**内存不足 / WinError 1455**  
关掉占内存程序后再跑克隆；必要时增大 Windows 页面文件。

**换电脑能否拷贝 `.venv`？**  
不建议。请在新机器重新执行 `voice-clone:install` / `prefetch`。

**ffmpeg / 模型下载失败**  
核对上文下载地址与网络（ffmpeg 用 gyan.dev；模型优先 hf-mirror）。可重试对应 `npm run` 命令。
