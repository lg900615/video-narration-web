# 口播台 · 网页版视频解说

独立于 Java Lab 的新项目：浏览器里按**主题**或**上传视频**生成带时间轴的口播解说稿（DeepSeek）。视频时长不限制（上传体积约 1GB 内）。

## 功能

- 主题模式：一句话主题 → 结构化解说稿（标题 / 钩子 / `【0-3s】` 分段 / CTA）
- 视频模式：上传短片；本机有 `ffmpeg` 时抽帧，再让模型写稿（也可只填内容说明）
- **页面设置**：API Key、Base URL、写稿/识图模型可选（含自定义）；Key 存浏览器 localStorage，也可继续用 `.env`
- **成片合成**（视频模式默认开启）：Windows TTS 旁白 + 字幕烧录进原视频，可预览/下载
- **抽帧配置**：最多帧数、均匀/固定间隔、是否送识图、可跳过抽帧
- **声音**：Windows TTS / **本地声音克隆（F5-TTS）** / 自定义音轨
- 一键复制全文；服务端落盘到 `data/outputs/`

本地克隆（不走云端，首次下模型约 1~2GB，CPU 会较慢）：

```powershell
npm run voice-clone:install
```

页面选「我的声音」，上传 8~15 秒清晰口播参考录音。

## 启动

```powershell
cd d:\Game\video-narration-web
copy .env.example .env
# 编辑 .env，填入 DEEPSEEK_API_KEY

npm install
npm run dev
```

浏览器打开：**http://127.0.0.1:5173/**  
API：**http://127.0.0.1:5174/**

| 脚本 | 说明 |
|------|------|
| `npm run dev` | 同时起 Vite 前端 + Express API |
| `npm run server` | 只起 API |
| `npm run build` / `npm start` | 构建后由 Express 托管静态页 |

## 环境变量

见 [.env.example](.env.example)：

- `DEEPSEEK_API_KEY`（必填）
- `DEEPSEEK_BASE_URL`（默认 `https://api.deepseek.com`）
- `DEEPSEEK_CHAT_MODEL` / `DEEPSEEK_VISION_MODEL`
- `PORT`（API 端口，默认 5174）

视频抽帧优先用**项目内置** `tools/ffmpeg/bin`（体积较大，默认不进 git）：

```powershell
npm run ffmpeg:install
```

也可使用 PATH / `%USERPROFILE%\tools\ffmpeg` / `FFMPEG_HOME`。没有 ffmpeg 时仍可只靠「内容说明」出稿。

## 目录

```
server/          Express API（写稿 / 抽帧）
src/             React 页面
data/outputs/    生成的 JSON 稿
data/uploads/    临时上传（用完删除）
```

## 与 Java Lab 的关系

本仓库是**新开项目**，不依赖 `java-ai-agent-lab`。口播字段与 Lab 第四十四/四十五课对齐，方便以后再接烧字幕 / TTS。
