# 安装与补充说明

从 GitHub 拉取代码后，**不能直接开箱运行**。`.env`、`ffmpeg` 二进制、声音克隆的 `.venv` / 模型体积大或含密钥，**默认不进仓库**，需在本机自行安装。

## 1. 基础运行（必装）

环境要求：

- Windows（TTS / 本机转写依赖 Windows 能力）
- Node.js（建议 20+）
- 网络可访问 DeepSeek API

```powershell
cd <项目目录>
copy .env.example .env
# 编辑 .env，填入 DEEPSEEK_API_KEY

npm install
npm run dev
```

- 前端：http://127.0.0.1:5173/
- API：http://127.0.0.1:5174/

也可在页面「模型与 Key」填写 Key（存浏览器 localStorage），不必只靠 `.env`。

| 脚本 | 说明 |
|------|------|
| `npm run dev` | 同时起前端 + API |
| `npm run server` | 只起 API（无 `--watch`，避免长任务被热重启打断） |
| `npm run server:watch` | 开发时自动重载 API |
| `npm run build` / `npm start` | 构建后由 Express 托管静态页 |

## 2. ffmpeg（成片 / 抽帧需要）

用途：抽帧识图、烧字幕、混音、导出成片。

仓库**不包含** `tools/ffmpeg/bin/`（单个 exe 超过 GitHub 100MB 限制）。本机安装：

```powershell
npm run ffmpeg:install
```

会下载到 `tools/ffmpeg/bin/`。也可改用：

- 系统 PATH 中的 ffmpeg
- `%USERPROFILE%\tools\ffmpeg`
- 环境变量 `FFMPEG_HOME`

没有 ffmpeg 时：仍可只靠「主题」或「视频内容说明」出解说稿，但无法可靠抽帧与合成成片。

## 3. 本地声音克隆（可选，「我的声音」）

用途：用你的参考录音做本地 F5-TTS 配音（不走云端克隆）。

仓库**不包含**：

- `tools/voice-clone/.venv/`（约 1.5GB+，且绑本机路径，换电脑不可直接复制）
- `tools/voice-clone/models/`（约 2GB 量级）

本机安装：

```powershell
npm run voice-clone:install
npm run voice-clone:prefetch
```

使用注意：

- 页面选「我的声音」，上传 **8~15 秒清晰口播**参考录音（不要音效）
- 建议填写「参考录音文案」；留空则尝试本机 Windows 转写
- **CPU 很慢**：整段旁白可能要数十分钟到数小时；建议空闲内存 **≥3GB**
- 有 NVIDIA GPU 会快很多（当前安装脚本偏 CPU 环境）
- 生成过程中不要重启 `npm run dev`、不要改 `server/` 代码

不需要克隆时，用 **Windows TTS** 或 **自定义音轨** 即可。

## 4. Windows TTS / 语音识别

- TTS：系统需安装中文语音包（设置 → 时间和语言 → 语音）
- 参考录音自动转写：依赖本机中文语音识别能力

## 5. 功能与依赖对照

| 能力 | 最低需要 |
|------|----------|
| 主题写稿 | Node + API Key |
| 视频写稿（只靠文字说明） | Node + API Key |
| 抽帧 + 识图写稿 | + ffmpeg + 识图模型可用 |
| 烧字幕 / 合成成片 | + ffmpeg |
| Windows TTS 旁白 | + 系统中文语音包 |
| 自定义音轨成片 | + ffmpeg + 上传音频 |
| 「我的声音」克隆 | + ffmpeg + voice-clone install/prefetch + 充足内存 |

## 6. 常见问题

**HTTP 502 / 空响应**  
多为 API（5174）中途崩溃或被重启。确认终端里 api 仍在跑；长任务期间不要热重启。

**抽 1 帧却有多句配音**  
抽帧数只影响识图参考；配音句数按解说时间轴分段，主要由**视频时长**决定。

**内存不足 / WinError 1455**  
关掉占内存程序后再跑克隆；必要时增大 Windows 页面文件。

**换电脑能否拷贝 `.venv`？**  
不建议。请在新机器重新执行 `voice-clone:install` / `prefetch`。
