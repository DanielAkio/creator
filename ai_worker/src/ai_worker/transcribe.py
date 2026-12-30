"""Transcrição local acelerada por GPU usando Qwen3-ASR (Transformers) ou faster-whisper."""

from __future__ import annotations

import os
import sys
import wave
from pathlib import Path
from typing import Callable

import numpy as np

DEFAULT_TRANSCRIPTION_MODEL = "Qwen/Qwen3-ASR-1.7B-hf"
SAMPLE_RATE = 16000

_DLL_HANDLES: list[object] = []


def is_qwen3_asr_model(model_size: str) -> bool:
    """Identifica se o modelo selecionado pertence à família Qwen3-ASR."""
    name = (model_size or "").strip().lower()
    return "qwen3-asr" in name or name.startswith("qwen/")


def _segment_audio_for_qwen(
    audio_array: np.ndarray,
    vad_filter: bool,
    sample_rate: int = SAMPLE_RATE,
    max_chunk_sec: float = 25.0,
    merge_gap_sec: float = 0.8,
    merge_max_sec: float = 20.0,
) -> list[tuple[int, int]]:
    """Divide o áudio em trechos (start_sample, end_sample) para inferência segura no Qwen3-ASR."""
    total_samples = len(audio_array)
    if total_samples == 0:
        return []

    if not vad_filter:
        chunk_samples = max(1, int(max_chunk_sec * sample_rate))
        return [
            (start, min(total_samples, start + chunk_samples))
            for start in range(0, total_samples, chunk_samples)
        ]

    from faster_whisper.vad import VadOptions, get_speech_timestamps

    vad_options = VadOptions(
        min_silence_duration_ms=500,
        max_speech_duration_s=max_chunk_sec,
        speech_pad_ms=250,
        min_speech_duration_ms=250,
    )
    raw_timestamps = get_speech_timestamps(
        audio_array,
        vad_options=vad_options,
        sampling_rate=sample_rate,
    )
    if not raw_timestamps:
        return []

    merge_gap_samples = int(merge_gap_sec * sample_rate)
    merge_max_samples = int(merge_max_sec * sample_rate)

    merged: list[tuple[int, int]] = []
    for item in raw_timestamps:
        start = max(0, int(item["start"]))
        end = min(total_samples, int(item["end"]))
        if end <= start:
            continue
        if (
            merged
            and (start - merged[-1][1]) <= merge_gap_samples
            and (end - merged[-1][0]) <= merge_max_samples
        ):
            merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))

    return merged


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
        if wf.getnchannels() != 1 or wf.getframerate() != SAMPLE_RATE or wf.getsampwidth() != 2:
            raise ValueError(
                f"Formato WAV inesperado: {wf.getnchannels()}ch, {wf.getframerate()}Hz, {wf.getsampwidth()*8}bit"
            )
        raw = wf.readframes(wf.getnframes())
    if not raw:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def _run_qwen3_asr_transcription(
    wav_path: Path | str,
    model_size: str,
    language: str,
    device: str,
    vad_filter: bool,
    initial_prompt: str | None,
    emit: Callable[[dict], None] | None,
) -> dict:
    """Executa transcrição com Qwen3-ASR nativo via Hugging Face Transformers."""
    import torch
    from transformers import AutoModelForMultimodalLM, AutoProcessor

    def _emit(payload: dict) -> None:
        if emit:
            emit(payload)

    if device == "auto":
        if torch.cuda.is_available():
            cuda_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
            attempts = [("cuda", cuda_dtype), ("cpu", torch.float32)]
        else:
            attempts = [("cpu", torch.float32)]
    elif device == "cuda":
        if not torch.cuda.is_available():
            raise RuntimeError("GPU CUDA solicitada, mas PyTorch não detectou CUDA disponível.")
        cuda_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        attempts = [("cuda", cuda_dtype)]
    else:
        attempts = [("cpu", torch.float32)]

    processor = None
    model = None
    dev_used = "cpu"
    compute_used = "float32"
    last_err: Exception | None = None

    for dev, dtype in attempts:
        dev_label = "GPU (CUDA)" if dev == "cuda" else "CPU"
        _emit({"type": "status", "message": f"Carregando modelo '{model_size}' em {dev_label}..."})
        try:
            processor = AutoProcessor.from_pretrained(model_size)
            model = AutoModelForMultimodalLM.from_pretrained(model_size, dtype=dtype).to(dev).eval()
            dev_used = dev
            compute_used = str(dtype).replace("torch.", "")
            break
        except Exception as exc:
            last_err = exc
            if device == "auto" and dev == "cuda":
                _emit({"type": "status", "message": "GPU indisponível; alternando para CPU (float32)..."})
                continue
            raise

    if model is None or processor is None:
        raise RuntimeError(f"Falha ao carregar modelo Qwen3-ASR: {last_err}")

    lang_param = None if (not language or language.lower() == "auto") else language.strip().lower()
    prompt_param = initial_prompt.strip() if initial_prompt and initial_prompt.strip() else None

    audio_array = load_wav_float32(wav_path)
    duration = round(len(audio_array) / float(SAMPLE_RATE), 2)

    if vad_filter:
        _emit({"type": "status", "message": "Detectando trechos de fala (VAD)..."})
    spans = _segment_audio_for_qwen(audio_array, vad_filter=vad_filter, sample_rate=SAMPLE_RATE)

    if not spans:
        _emit({"type": "progress", "ratio": 1.0, "current": duration, "duration": duration})
        return {
            "segments": [],
            "language": lang_param or "unknown",
            "duration": duration,
            "device_used": dev_used,
            "compute_type_used": compute_used,
        }

    dev_label = "GPU (CUDA)" if dev_used == "cuda" else "CPU"
    _emit({"type": "status", "message": f"Transcrevendo em {dev_label} ({model_size})..."})

    batch_size = 4 if dev_used == "cuda" else 1
    segments: list[dict] = []
    detected_language: str | None = lang_param

    for batch_start in range(0, len(spans), batch_size):
        batch_spans = spans[batch_start : batch_start + batch_size]
        batch_audios = [audio_array[s:e] for s, e in batch_spans]

        inputs = processor.apply_transcription_request(
            audio=batch_audios,
            language=lang_param,
            prompt=prompt_param,
        )
        inputs = inputs.to(model.device, model.dtype)

        with torch.inference_mode():
            output_ids = model.generate(
                **inputs,
                max_new_tokens=512,
                do_sample=False,
            )

        generated_ids = output_ids[:, inputs["input_ids"].shape[1] :]
        raw_texts = processor.tokenizer.batch_decode(generated_ids, skip_special_tokens=True)
        parsed_items = processor.parse_output(raw_texts)
        if isinstance(parsed_items, dict):
            parsed_items = [parsed_items]

        for (start_sample, end_sample), parsed in zip(batch_spans, parsed_items):
            start_sec = round(start_sample / float(SAMPLE_RATE), 2)
            end_sec = round(end_sample / float(SAMPLE_RATE), 2)
            text = str(parsed.get("transcription") or "").strip()
            if not detected_language and parsed.get("language"):
                detected_language = str(parsed["language"]).strip().lower()
            if text:
                seg = {
                    "start": start_sec,
                    "end": end_sec,
                    "text": text,
                }
                segments.append(seg)
                _emit({"type": "segment", "segment": seg})

            ratio = min(1.0, end_sec / duration) if duration > 0 else 0.0
            _emit(
                {
                    "type": "progress",
                    "ratio": round(ratio, 4),
                    "current": end_sec,
                    "duration": duration,
                }
            )

        del inputs, output_ids, generated_ids
        if dev_used == "cuda":
            torch.cuda.empty_cache()

    _emit({"type": "progress", "ratio": 1.0, "current": duration, "duration": duration})

    return {
        "segments": segments,
        "language": detected_language or lang_param or "unknown",
        "duration": duration,
        "device_used": dev_used,
        "compute_type_used": compute_used,
    }


def _run_whisper_transcription(
    wav_path: Path | str,
    model_size: str,
    language: str,
    device: str,
    vad_filter: bool,
    initial_prompt: str | None,
    emit: Callable[[dict], None] | None,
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


def run_transcription(
    wav_path: Path | str,
    model_size: str = DEFAULT_TRANSCRIPTION_MODEL,
    language: str = "pt",
    device: str = "auto",
    vad_filter: bool = True,
    initial_prompt: str | None = None,
    emit: Callable[[dict], None] | None = None,
) -> dict:
    """Despacha a transcrição para Qwen3-ASR (Transformers) ou faster-whisper."""
    if is_qwen3_asr_model(model_size):
        return _run_qwen3_asr_transcription(
            wav_path=wav_path,
            model_size=model_size,
            language=language,
            device=device,
            vad_filter=vad_filter,
            initial_prompt=initial_prompt,
            emit=emit,
        )

    return _run_whisper_transcription(
        wav_path=wav_path,
        model_size=model_size,
        language=language,
        device=device,
        vad_filter=vad_filter,
        initial_prompt=initial_prompt,
        emit=emit,
    )
