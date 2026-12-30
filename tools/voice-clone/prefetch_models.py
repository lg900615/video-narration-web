#!/usr/bin/env python3
"""预下载 F5-TTS / Vocos 到项目 models/（真实文件，离线推理用）。"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS", "1")
os.environ.pop("HF_HUB_OFFLINE", None)
os.environ.pop("TRANSFORMERS_OFFLINE", None)

ROOT = Path(__file__).resolve().parent
MODELS = ROOT / "models"
VOCOS_DIR = MODELS / "vocos-mel-24khz"
F5_CKPT = MODELS / "F5TTS_v1_Base" / "model_1250000.safetensors"


def clear_broken_hf_cache() -> None:
    hub = Path.home() / ".cache" / "huggingface" / "hub"
    for name in ("models--charactr--vocos-mel-24khz", "models--SWivid--F5-TTS"):
        blobs = hub / name / "blobs"
        if not blobs.is_dir():
            continue
        for p in blobs.iterdir():
            try:
                if p.is_file() and p.stat().st_size == 0:
                    print(f"remove empty cache blob: {p}")
                    p.unlink()
            except OSError:
                pass


def ensure_file(path: Path, min_bytes: int) -> bool:
    return path.is_file() and path.stat().st_size >= min_bytes


def download_into(repo_id: str, filename: str, local_dir: Path, dest: Path, min_bytes: int) -> None:
    from huggingface_hub import hf_hub_download

    local_dir.mkdir(parents=True, exist_ok=True)
    if ensure_file(dest, min_bytes):
        print(f"OK skip {dest} ({dest.stat().st_size} bytes)")
        return
    if dest.exists() and dest.stat().st_size < min_bytes:
        print(f"remove incomplete {dest} ({dest.stat().st_size} bytes)")
        dest.unlink()

    print(f"Downloading {repo_id}/{filename} -> {dest}")
    path = hf_hub_download(
        repo_id=repo_id,
        filename=filename,
        local_dir=str(local_dir),
        local_dir_use_symlinks=False,
        force_download=True,
    )
    src = Path(path)
    if src.resolve() != dest.resolve():
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            dest.unlink()
        shutil.copy2(src, dest)

    if not ensure_file(dest, min_bytes):
        size = dest.stat().st_size if dest.exists() else 0
        raise SystemExit(
            f"download incomplete: {dest} size={size} (need >= {min_bytes}). "
            "换网络后重试: npm run voice-clone:prefetch"
        )
    print(f"  saved {dest.stat().st_size} bytes")


def main() -> int:
    print(f"HF_ENDPOINT={os.environ.get('HF_ENDPOINT')}")
    print(f"models dir={MODELS}")
    try:
        import huggingface_hub  # noqa: F401
    except Exception as e:
        print(f"import failed: {e}", file=sys.stderr)
        print("请先: npm run voice-clone:install", file=sys.stderr)
        return 3

    clear_broken_hf_cache()

    download_into(
        "charactr/vocos-mel-24khz",
        "config.yaml",
        VOCOS_DIR,
        VOCOS_DIR / "config.yaml",
        100,
    )
    download_into(
        "charactr/vocos-mel-24khz",
        "pytorch_model.bin",
        VOCOS_DIR,
        VOCOS_DIR / "pytorch_model.bin",
        10_000_000,
    )
    download_into(
        "SWivid/F5-TTS",
        "F5TTS_v1_Base/model_1250000.safetensors",
        MODELS,
        F5_CKPT,
        100_000_000,
    )

    print("OK. Local models ready under tools/voice-clone/models/")
    print("Next: extract_shards.py (npm run voice-clone:prefetch 已串联)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
