# 项目内置 ffmpeg

仓库不包含 `bin/`（体积大，单文件超过 GitHub 100MB 限制）。

在项目根目录运行一次：

```powershell
npm run ffmpeg:install
```

- **下载地址**：https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip  
- **安装位置**：本目录 `bin/ffmpeg.exe`、`ffprobe.exe`（可选 `ffplay.exe`）

服务端抽帧 / 成片会**优先**使用这里的二进制；也可改用系统 PATH、`%USERPROFILE%\tools\ffmpeg` 或环境变量 `FFMPEG_HOME`。
