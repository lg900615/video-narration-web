#!/usr/bin/env python3
"""本地 F5-TTS 零样本克隆：参考音色 + 文案 → wav。

支持单条：
  --ref --ref-text --text --out

或批量（只加载一次模型，适合多句旁白）：
  --job job.json
  job = { ref, refText, speed?, nfe?, items:[{text,out}, ...] }
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import threading
import wave
from pathlib import Path

# 必须在 import huggingface / f5_tts 之前设置（国内直连常超时）
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS", "1")

ROOT = Path(__file__).resolve().parent
VOCOS_DIR = ROOT / "models" / "vocos-mel-24khz"
F5_CKPT = ROOT / "models" / "F5TTS_v1_Base" / "model_1250000.safetensors"
F5_SHARDS = ROOT / "models" / "F5TTS_v1_Base" / "shards_fp16"
F5_SHARD_INDEX = F5_SHARDS / "index.json"


def split_text(text: str, max_chars: int = 80) -> list[str]:
    text = re.sub(r"\s+", " ", text.strip())
    if not text:
        return []
    parts = re.split(r"(?<=[。！？；.!?;])", text)
    chunks: list[str] = []
    buf = ""
    for p in parts:
        p = p.strip()
        if not p:
            continue
        if len(buf) + len(p) <= max_chars:
            buf += p
        else:
            if buf:
                chunks.append(buf)
            if len(p) <= max_chars:
                buf = p
            else:
                for i in range(0, len(p), max_chars):
                    chunks.append(p[i : i + max_chars])
                buf = ""
    if buf:
        chunks.append(buf)
    return chunks or [text[:max_chars]]


def require_local_models() -> tuple[str, str]:
    vocos_cfg = VOCOS_DIR / "config.yaml"
    vocos_bin = VOCOS_DIR / "pytorch_model.bin"
    has_ckpt = F5_CKPT.is_file() and F5_CKPT.stat().st_size >= 100_000_000
    has_shards = F5_SHARD_INDEX.is_file()
    if (
        not vocos_cfg.is_file()
        or not vocos_bin.is_file()
        or vocos_bin.stat().st_size < 10_000_000
        or not (has_ckpt or has_shards)
    ):
        print(
            "本地模型不完整（可能上次下载被限流成空文件）。请先运行:\n"
            "  npm run voice-clone:prefetch",
            file=sys.stderr,
        )
        raise SystemExit(4)
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    return str(VOCOS_DIR), str(F5_CKPT)


def check_memory() -> None:
    try:
        import ctypes

        class _MemStatus(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]

        m = _MemStatus()
        m.dwLength = ctypes.sizeof(_MemStatus)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
        free_gb = m.ullAvailPhys / (1024**3)
        if free_gb < 2.5:
            print(
                f"内存不足：当前可用约 {free_gb:.1f}GB，建议至少空出 3GB 再跑本地克隆。"
                "请关掉浏览器/其它程序后重试。",
                file=sys.stderr,
            )
            raise SystemExit(5)
    except SystemExit:
        raise
    except Exception:
        pass


def ensure_ffmpeg_on_path() -> None:
    ffmpeg_bin = ROOT.parent.parent / "tools" / "ffmpeg" / "bin"
    if not ffmpeg_bin.is_dir():
        ffmpeg_bin = ROOT.parent / "ffmpeg" / "bin"
    if ffmpeg_bin.is_dir():
        os.environ["PATH"] = str(ffmpeg_bin) + os.pathsep + os.environ.get("PATH", "")


def build_tts(vocos_local: str, ckpt_file: str):
    import gc

    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio
    from f5_tts.api import F5TTS
    from f5_tts.infer import utils_infer
    from f5_tts.model import CFM
    from f5_tts.model.utils import get_tokenizer
    from importlib.resources import files as pkg_files

    def _load_audio(uri, *args, **kwargs):
        data, sr = sf.read(str(uri), dtype="float32")
        if getattr(data, "ndim", 1) > 1:
            data = data.mean(axis=1)
        wav = torch.from_numpy(np.asarray(data)).unsqueeze(0)
        return wav, int(sr)

    torchaudio.load = _load_audio  # type: ignore[assignment]
    utils_infer.torchaudio.load = _load_audio  # type: ignore[attr-defined]

    def load_checkpoint_lowmem(model, ckpt_path, device, dtype=None, use_ema=True):
        from safetensors import safe_open

        dtype = torch.float16 if dtype is None else dtype
        model = model.to(dtype)
        params = dict(model.named_parameters())
        buffers = dict(model.named_buffers())
        loaded = 0

        def assign(name: str, tensor: torch.Tensor) -> None:
            nonlocal loaded
            if name in params:
                with torch.no_grad():
                    params[name].copy_(tensor.to(dtype=params[name].dtype))
                loaded += 1
            elif name in buffers:
                buffers[name].copy_(tensor.to(dtype=buffers[name].dtype))
                loaded += 1

        if F5_SHARD_INDEX.is_file():
            mapping = json.loads(F5_SHARD_INDEX.read_text(encoding="utf-8"))
            print(f"Load F5 shards from {F5_SHARDS} ({len(mapping)} tensors)")
            for i, (name, fname) in enumerate(mapping.items()):
                tensor = torch.load(F5_SHARDS / fname, map_location="cpu", weights_only=True)
                try:
                    assign(name, tensor)
                finally:
                    del tensor
                if i % 80 == 0:
                    gc.collect()
        else:
            with safe_open(ckpt_path, framework="pt", device="cpu") as f:
                for key in f.keys():
                    if key in ("initted", "step"):
                        continue
                    name = key.replace("ema_model.", "") if use_ema else key
                    if name in (
                        "mel_spec.mel_stft.mel_scale.fb",
                        "mel_spec.mel_stft.spectrogram.window",
                    ):
                        continue
                    tensor = f.get_tensor(key)
                    try:
                        assign(name, tensor)
                    finally:
                        del tensor
        gc.collect()
        print(f"loaded {loaded} tensors into model (fp16, streaming)")
        return model.to(device)

    def load_model_lowmem(
        model_cls,
        model_cfg,
        ckpt_path,
        mel_spec_type=utils_infer.mel_spec_type,
        vocab_file="",
        ode_method=utils_infer.ode_method,
        use_ema=True,
        device="cpu",
    ):
        if vocab_file == "":
            vocab_file = str(pkg_files("f5_tts").joinpath("infer/examples/vocab.txt"))
        print("\nvocab : ", vocab_file)
        print("token :  custom")
        print("model : ", ckpt_path, "\n")
        vocab_char_map, vocab_size = get_tokenizer(vocab_file, "custom")
        prev_dtype = torch.get_default_dtype()
        torch.set_default_dtype(torch.float16)
        try:
            model = CFM(
                transformer=model_cls(
                    **model_cfg, text_num_embeds=vocab_size, mel_dim=utils_infer.n_mel_channels
                ),
                mel_spec_kwargs=dict(
                    n_fft=utils_infer.n_fft,
                    hop_length=utils_infer.hop_length,
                    win_length=utils_infer.win_length,
                    n_mel_channels=utils_infer.n_mel_channels,
                    target_sample_rate=utils_infer.target_sample_rate,
                    mel_spec_type=mel_spec_type,
                ),
                odeint_kwargs=dict(method=ode_method),
                vocab_char_map=vocab_char_map,
            )
        finally:
            torch.set_default_dtype(prev_dtype)
        gc.collect()
        return load_checkpoint_lowmem(model, ckpt_path, device, dtype=torch.float16, use_ema=use_ema)

    utils_infer.load_checkpoint = load_checkpoint_lowmem
    utils_infer.load_model = load_model_lowmem
    torch.set_num_threads(max(1, min(4, os.cpu_count() or 2)))
    gc.collect()

    print(f"Load vocos from local path {vocos_local}")
    print(f"Load F5-TTS ckpt from {ckpt_file}")
    try:
        return F5TTS(ckpt_file=ckpt_file, vocoder_local_path=vocos_local, device="cpu")
    except OSError as e:
        if getattr(e, "winerror", None) == 1455 or "1455" in str(e):
            print(
                "内存不足（WinError 1455）。请关掉浏览器等占内存程序，或增大 Windows 虚拟内存后重试。",
                file=sys.stderr,
            )
            raise SystemExit(5) from e
        raise


def synthesize_one(tts, ref: str, ref_text: str, text: str, out: Path, speed: float, nfe: int) -> None:
    chunks = split_text(text, 80)
    out.parent.mkdir(parents=True, exist_ok=True)
    if len(chunks) == 1:
        tts.infer(
            ref_file=ref,
            ref_text=ref_text,
            gen_text=chunks[0],
            file_wave=str(out),
            speed=speed,
            nfe_step=nfe,
        )
        return

    tmp_dir = Path(tempfile.mkdtemp(prefix="f5chunks-"))
    paths: list[Path] = []
    try:
        for i, chunk in enumerate(chunks):
            p = tmp_dir / f"c{i:03d}.wav"
            tts.infer(
                ref_file=ref,
                ref_text=ref_text,
                gen_text=chunk,
                file_wave=str(p),
                speed=speed,
                nfe_step=nfe,
            )
            paths.append(p)
        frames = []
        sr = None
        nch = 1
        sw = 2
        for p in paths:
            with wave.open(str(p), "rb") as w:
                if sr is None:
                    sr = w.getframerate()
                    nch = w.getnchannels()
                    sw = w.getsampwidth()
                frames.append(w.readframes(w.getnframes()))
        with wave.open(str(out), "wb") as w:
            w.setnchannels(nch)
            w.setsampwidth(sw)
            w.setframerate(sr)
            for f in frames:
                w.writeframes(f)
    finally:
        for p in paths:
            try:
                p.unlink()
            except OSError:
                pass
        try:
            tmp_dir.rmdir()
        except OSError:
            pass


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", default="", help="批量任务 JSON（推荐，只加载一次模型）")
    ap.add_argument("--ref", default="")
    ap.add_argument("--ref-text", default="")
    ap.add_argument("--text", default="")
    ap.add_argument("--out", default="")
    ap.add_argument("--speed", type=float, default=1.0)
    ap.add_argument("--nfe", type=int, default=0, help="采样步数；0=CPU 用 8，GPU 用 32")
    args = ap.parse_args()

    items: list[dict] = []
    ref = ""
    ref_text = ""
    speed = float(args.speed)
    nfe = int(args.nfe)

    if args.job:
        job_path = Path(args.job)
        job = json.loads(job_path.read_text(encoding="utf-8"))
        ref = str(job.get("ref") or "")
        ref_text = str(job.get("refText") or "").strip()
        speed = float(job.get("speed") or speed)
        nfe = int(job.get("nfe") or nfe)
        items = list(job.get("items") or [])
    else:
        ref = args.ref
        ref_text = str(args.ref_text or "").strip()
        if args.text and args.out:
            items = [{"text": args.text, "out": args.out}]

    if not ref or not Path(ref).is_file():
        print(f"ref missing: {ref}", file=sys.stderr)
        return 2
    if not ref_text:
        print(
            "缺少参考录音文案（--ref-text / job.refText）。请在页面填写，或让服务端用本机转写后传入。",
            file=sys.stderr,
        )
        return 6
    if not items:
        print("no items to synthesize", file=sys.stderr)
        return 2

    vocos_local, ckpt_file = require_local_models()
    check_memory()
    ensure_ffmpeg_on_path()

    try:
        tts = build_tts(vocos_local, ckpt_file)
    except Exception as e:
        print(f"import/load f5_tts failed: {e}", file=sys.stderr)
        print("请先运行: npm run voice-clone:install / prefetch", file=sys.stderr)
        return 3

    if nfe <= 0:
        nfe = 8 if str(getattr(tts, "device", "cpu")) == "cpu" else 32
    print(f"batch items={len(items)} nfe={nfe} speed={speed}", flush=True)

    for i, item in enumerate(items):
        text = str(item.get("text") or "").strip()
        out = Path(str(item.get("out") or ""))
        if not text or not out:
            print(f"skip bad item {i}", file=sys.stderr, flush=True)
            continue
        print(f"[{i + 1}/{len(items)}] gen: {text[:40]}...", flush=True)
        stop_hb = threading.Event()

        def _heartbeat() -> None:
            mins = 0
            while not stop_hb.wait(300):
                mins += 5
                print(
                    f"[{i + 1}/{len(items)}] still working ~{mins} min...",
                    flush=True,
                )

        hb = threading.Thread(target=_heartbeat, daemon=True)
        hb.start()
        try:
            synthesize_one(tts, ref, ref_text, text, out, speed, nfe)
        finally:
            stop_hb.set()
        print(f"OK {out}", flush=True)

    print(f"DONE count={len(items)}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
