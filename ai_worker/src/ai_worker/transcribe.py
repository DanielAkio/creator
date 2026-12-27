"""Transcrição local acelerada por GPU usando faster-whisper + leitura direta de WAV."""

from __future__ import annotations

import os
import sys
import wave
from pathlib import Path
from typing import Callable

import numpy as np

_DLL_HANDLES: list[object] = []


def register_nvidia_dll_paths() -> list[Path]:
    """Registra DLLs CUDA 12 / cuDNN 9 do ambiente virtual no Windows."""
    if sys.platform != "win32":
        return []

    registered: list[Path] = []
    seen: set[Path] = set()
    rel_dirs = (
        Path("nvidia") / "cublas" / "bin",
        Path("nvidia") / "cudnn" / "bin",
        Path("nvidia") / "cuda_nvrtc" / "bin",
    )

    for entry in sys.path:
        if not entry:
            continue
        root = Path(entry)
        if not root.is_dir():
            continue
        for rel in rel_dirs:
            candidate = (root / rel).resolve()
            if candidate.is_dir() and candidate not in seen:
                seen.add(candidate)
                if hasattr(os, "add_dll_directory"):
                    _DLL_HANDLES.append(os.add_dll_directory(str(candidate)))
                current_path = os.environ.get("PATH", "")
                if str(candidate) not in current_path:
                    os.environ["PATH"] = f"{candidate}{os.pathsep}{current_path}"
                registered.append(candidate)

    return registered


def load_wav_float32(wav_path: Path | str) -> np.ndarray:
    """Lê WAV 16 kHz mono 16-bit PCM direto para float32 [-1, 1], sem depender do PyAV."""
    with wave.open(str(wav_path), "rb") as wf:
        if wf.getnchannels() != 1 or wf.getframerate() != 16000 or wf.getsampwidth() != 2:
            raise ValueError(
                f"Formato WAV inesperado: {wf.getnchannels()}ch, {wf.getframerate()}Hz, {wf.getsampwidth()*8}bit"
            )
        raw = wf.readframes(wf.getnframes())
    if not raw:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def run_transcription(
    wav_path: Path | str,
    model_size: str = "large-v3",
    language: str = "pt",
    device: str = "auto",
    vad_filter: bool = True,
    initial_prompt: str | None = None,
    emit: Callable[[dict], None] | None = None,
) -> dict:
    """Executa transcrição com faster-whisper e emite eventos de progresso."""
    register_nvidia_dll_paths()
    from faster_whisper import WhisperModel

    def _emit(payload: dict) -> None:
        if emit:
            emit(payload)

    if device == "auto":
        attempts = [("cuda", "float16"), ("cpu", "int8")]
    elif device == "cuda":
        attempts = [("cuda", "float16")]
    else:
        attempts = [("cpu", "int8")]

    model = None
    dev_used = "cpu"
    compute_used = "int8"
    last_err: Exception | None = None

    for dev, compute_type in attempts:
        dev_label = "GPU (CUDA)" if dev == "cuda" else "CPU"
        _emit({"type": "status", "message": f"Carregando modelo '{model_size}' em {dev_label}..."})
        try:
            model = WhisperModel(model_size, device=dev, compute_type=compute_type)
            dev_used = dev
            compute_used = compute_type
            break
        except Exception as exc:
            last_err = exc
            if device == "auto" and dev == "cuda":
                _emit({"type": "status", "message": "GPU indisponível; alternando para CPU (int8)..."})
                continue
            raise

    if model is None:
        raise RuntimeError(f"Falha ao carregar modelo Whisper: {last_err}")

    lang_param = None if (not language or language.lower() == "auto") else language.strip().lower()
    prompt_param = initial_prompt.strip() if initial_prompt and initial_prompt.strip() else None

    audio_array = load_wav_float32(wav_path)
    _emit({"type": "status", "message": f"Transcrevendo em {'GPU (CUDA)' if dev_used == 'cuda' else 'CPU'} ({model_size})..."})

    vad_params = {"min_silence_duration_ms": 500} if vad_filter else None
    segments_iter, info = model.transcribe(
        audio_array,
        language=lang_param,
        vad_filter=vad_filter,
        vad_parameters=vad_params,
        beam_size=5,
        condition_on_previous_text=True,
        initial_prompt=prompt_param,
    )

    duration = float(getattr(info, "duration", 0.0) or 0.0)
    segments: list[dict] = []

    for raw_seg in segments_iter:
        text = (raw_seg.text or "").strip()
        if not text:
            continue
        seg = {
            "start": round(float(raw_seg.start), 2),
            "end": round(float(raw_seg.end), 2),
            "text": text,
        }
        segments.append(seg)
        _emit({"type": "segment", "segment": seg})
        ratio = min(1.0, seg["end"] / duration) if duration > 0 else 0.0
        _emit(
            {
                "type": "progress",
                "ratio": round(ratio, 4),
                "current": seg["end"],
                "duration": duration,
            }
        )

    _emit({"type": "progress", "ratio": 1.0, "current": duration, "duration": duration})

    return {
        "segments": segments,
        "language": str(getattr(info, "language", lang_param or "unknown")),
        "duration": duration,
        "device_used": dev_used,
        "compute_type_used": compute_used,
    }
