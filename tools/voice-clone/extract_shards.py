#!/usr/bin/env python3
"""把 F5-TTS safetensors 拆成 fp16 分片（低内存机器加载用）。"""
from __future__ import annotations

import gc
import json
import re
import sys
from pathlib import Path

import torch
from safetensors import safe_open

ROOT = Path(__file__).resolve().parent
CKPT = ROOT / "models" / "F5TTS_v1_Base" / "model_1250000.safetensors"
SHARD_DIR = ROOT / "models" / "F5TTS_v1_Base" / "shards_fp16"
INDEX = SHARD_DIR / "index.json"


def safe_name(key: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_.-]+", "_", key)[:180]


def main() -> int:
    if not CKPT.is_file() or CKPT.stat().st_size < 100_000_000:
        print(f"missing ckpt: {CKPT}", file=sys.stderr)
        print("先运行: npm run voice-clone:prefetch", file=sys.stderr)
        return 2

    SHARD_DIR.mkdir(parents=True, exist_ok=True)
    mapping: dict[str, str] = {}
    if INDEX.is_file():
        try:
            mapping = json.loads(INDEX.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            mapping = {}

    print(f"extract {CKPT} -> {SHARD_DIR}")
    with safe_open(str(CKPT), framework="pt", device="cpu") as f:
        keys = [k for k in f.keys() if k not in ("initted", "step")]
        print(f"keys={len(keys)}")
        for i, key in enumerate(keys):
            name = key.replace("ema_model.", "")
            if name in (
                "mel_spec.mel_stft.mel_scale.fb",
                "mel_spec.mel_stft.spectrogram.window",
            ):
                continue
            fname = safe_name(name) + ".pt"
            dest = SHARD_DIR / fname
            if dest.is_file() and dest.stat().st_size > 0 and mapping.get(name) == fname:
                continue
            tensor = f.get_tensor(key).half().contiguous()
            torch.save(tensor, dest)
            del tensor
            mapping[name] = fname
            if i % 40 == 0:
                print(f"  {i}/{len(keys)}")
                gc.collect()

    INDEX.write_text(json.dumps(mapping, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"OK shards={len(mapping)} index={INDEX}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
