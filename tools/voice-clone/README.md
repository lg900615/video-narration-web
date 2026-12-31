# 本地声音克隆（F5-TTS）

前置：本机已装 **Python 3.11**（https://www.python.org/downloads/）。

```powershell
# 在项目根目录
npm run voice-clone:install
npm run voice-clone:prefetch
```

## 安装会用到的地址

| 步骤 | 内容 | 地址 |
|------|------|------|
| `install` | PyTorch CPU + torchaudio | https://download.pytorch.org/whl/cpu （失败回退 PyPI） |
| `install` | f5-tts 及依赖 | PyPI（`uv pip install f5-tts`） |
| `prefetch` | Hugging Face 镜像 | https://hf-mirror.com （可用环境变量 `HF_ENDPOINT`） |
| `prefetch` | F5-TTS 权重 | https://huggingface.co/SWivid/F5-TTS |
| `prefetch` | Vocos 声码器 | https://huggingface.co/charactr/vocos-mel-24khz |

- `install`：创建 `.venv`，装 `f5-tts` + CPU PyTorch  
- `prefetch`：下载 Vocos / F5 到 `models/`，并拆成 `shards_fp16/`（低内存加载）

推理走本地文件 + `HF_HUB_OFFLINE=1`，不再访问 huggingface.co。

## 注意

- **CPU 很慢**：短句「你好。」实测约 15~20 分钟；长旁白可能要数小时。有 NVIDIA GPU 会快很多。  
- **内存**：建议空闲内存 ≥ 3～4GB；不足时会 WinError 1455 / 卡死。  
- 参考录音 8~15 秒清晰口播，并填写参考文案。  
- 页面可调：克隆音质（采样步）、旁白响度、防叠句。
