"""Transcrição local usando Qwen3-ASR 1.7B (Transformers) com idioma e GPU/CPU automáticos."""

from __future__ import annotations

import wave
from pathlib import Path
from typing import Callable

import numpy as np

QWEN3_ASR_MODEL = "Qwen/Qwen3-ASR-1.7B-hf"
QWEN3_ASR_REVISION = "bcd2b5b7f32b480ab5790554cfa8347f246a14f3"
SAMPLE_RATE = 16000


def _segment_audio(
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

    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad

    vad_model = load_silero_vad()
    waveform = torch.from_numpy(np.ascontiguousarray(audio_array, dtype=np.float32))
    raw_timestamps = get_speech_timestamps(
        waveform,
        vad_model,
        sampling_rate=sample_rate,
        min_silence_duration_ms=500,
        max_speech_duration_s=max_chunk_sec,
        speech_pad_ms=250,
        min_speech_duration_ms=250,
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


def run_transcription(
    wav_path: Path | str,
    vad_filter: bool = True,
    initial_prompt: str | None = None,
    emit: Callable[[dict], None] | None = None,
) -> dict:
    """Executa transcrição com Qwen3-ASR 1.7B com idioma e GPU/CPU automáticos."""
    import torch
    from transformers import AutoModelForMultimodalLM, AutoProcessor

    def _emit(payload: dict) -> None:
        if emit:
            emit(payload)

    if torch.cuda.is_available():
        cuda_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        attempts = [("cuda", cuda_dtype), ("cpu", torch.float32)]
    else:
        attempts = [("cpu", torch.float32)]

    processor = None
    model = None
    dev_used = "cpu"
    compute_used = "float32"
    last_err: Exception | None = None

    for dev, dtype in attempts:
        dev_label = "GPU (CUDA)" if dev == "cuda" else "CPU"
        _emit({"type": "status", "message": f"Carregando '{QWEN3_ASR_MODEL}' em {dev_label}..."})
        try:
            processor = AutoProcessor.from_pretrained(
                QWEN3_ASR_MODEL, revision=QWEN3_ASR_REVISION
            )
            model = (
                AutoModelForMultimodalLM.from_pretrained(
                    QWEN3_ASR_MODEL,
                    revision=QWEN3_ASR_REVISION,
                    dtype=dtype,
                )
                .to(dev)
                .eval()
            )
            dev_used = dev
            compute_used = str(dtype).replace("torch.", "")
            break
        except Exception as exc:
            last_err = exc
            if dev == "cuda":
                _emit({"type": "status", "message": "GPU indisponível; alternando para CPU (float32)..."})
                continue
            raise

    if model is None or processor is None:
        raise RuntimeError(f"Falha ao carregar modelo Qwen3-ASR: {last_err}")

    prompt_param = initial_prompt.strip() if initial_prompt and initial_prompt.strip() else None

    audio_array = load_wav_float32(wav_path)
    duration = round(len(audio_array) / float(SAMPLE_RATE), 2)

    if vad_filter:
        _emit({"type": "status", "message": "Cortando silêncio (detectando trechos de fala)..."})
    spans = _segment_audio(audio_array, vad_filter=vad_filter, sample_rate=SAMPLE_RATE)

    if not spans:
        _emit({"type": "progress", "ratio": 1.0, "current": duration, "duration": duration})
        return {
            "segments": [],
            "language": "unknown",
            "duration": duration,
            "device_used": dev_used,
            "compute_type_used": compute_used,
        }

    dev_label = "GPU (CUDA)" if dev_used == "cuda" else "CPU"
    _emit({"type": "status", "message": f"Transcrevendo em {dev_label} ({QWEN3_ASR_MODEL})..."})

    batch_size = 4 if dev_used == "cuda" else 1
    segments: list[dict] = []
    detected_language: str | None = None

    for batch_start in range(0, len(spans), batch_size):
        batch_spans = spans[batch_start : batch_start + batch_size]
        batch_audios = [audio_array[s:e] for s, e in batch_spans]

        inputs = processor.apply_transcription_request(
            audio=batch_audios,
            language=None,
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
        "language": detected_language or "unknown",
        "duration": duration,
        "device_used": dev_used,
        "compute_type_used": compute_used,
    }
