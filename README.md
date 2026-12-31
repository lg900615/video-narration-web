# 口播台 · 网页版视频解说

浏览器里按**主题**或**上传视频**生成带时间轴的口播解说稿。写稿/识图模型、Base URL、API Key 均可在页面自定义（兼容 OpenAI 格式接口，默认可用 DeepSeek）。视频时长、上传体积均不设上限（实际受本机磁盘与浏览器约束）。

> 从仓库克隆后的安装步骤、ffmpeg / 声音克隆等补充说明，见 **[SETUP.md](SETUP.md)**。

## 功能

- 主题模式：一句话主题 → 结构化解说稿（标题 / 钩子 / `【0-3s】` 分段 / CTA）
- 视频模式：上传短片；本机有 `ffmpeg` 时抽帧，再让模型写稿（也可只填内容说明）
- **页面设置**：API Key、Base URL、写稿/识图模型可选（含自定义）；Key 存浏览器 localStorage，也可继续用 `.env`
- **成片合成**（视频模式默认开启）：Windows TTS 旁白 + 字幕烧录进原视频，可预览/下载
- **抽帧配置**：最多帧数、均匀/固定间隔、是否送识图、可跳过抽帧
- **声音**：Windows TTS / **本地声音克隆（F5-TTS）** / 自定义音轨
- 生成进度条；一键复制全文；服务端落盘到 `data/outputs/`

## 快速启动

```powershell
copy .env.example .env
# 编辑 .env，填入 DEEPSEEK_API_KEY

npm install
npm run dev
```

浏览器打开：**http://127.0.0.1:5173/**  
API：**http://127.0.0.1:5174/**

成片抽帧、本地「我的声音」等依赖安装、**各工具下载地址**，请看 [SETUP.md](SETUP.md)（含 Node / ffmpeg / Python / PyTorch / 模型镜像一览表）。

## 环境变量

见 [.env.example](.env.example)：

- `DEEPSEEK_API_KEY`（必填）
- `DEEPSEEK_BASE_URL`（默认 `https://api.deepseek.com`）
- `DEEPSEEK_CHAT_MODEL` / `DEEPSEEK_VISION_MODEL`
- `PORT`（API 端口，默认 5174）

## 目录

```
server/          Express API（写稿 / 抽帧 / 成片）
src/             React 页面
data/outputs/    生成的 JSON 稿与成片
data/uploads/    临时上传（用完删除）
tools/ffmpeg/    内置 ffmpeg 安装说明（bin 需本机安装）
tools/voice-clone/ 本地克隆脚本（.venv / models 需本机安装）
SETUP.md         安装与补充说明
```
