# 本地声音克隆（F5-TTS）

```powershell
# 在项目根目录
npm run voice-clone:install
npm run voice-clone:prefetch
```

- `install`：创建 `.venv`，装 `f5-tts` + CPU PyTorch  
- `prefetch`：从 hf-mirror 下载 Vocos / F5 权重到 `models/`，并拆成 `shards_fp16/`（低内存加载）

推理走本地文件 + `HF_HUB_OFFLINE=1`，不再访问 huggingface.co。

## 注意

- **CPU 很慢**：短句「你好。」实测约 15~20 分钟；长旁白可能要数小时。有 NVIDIA GPU 会快很多。  
- **内存**：建议空闲内存 ≥ 4GB；不足时会 WinError 1455 / 卡死。  
- 参考录音 8~15 秒清晰口播，并填写参考文案。
