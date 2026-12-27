"""Testes automatizados do Python AI Worker."""

from __future__ import annotations

import wave
from pathlib import Path

import numpy as np

from ai_worker.gemini_seo import (
    YoutubeSeoOutput,
    build_seo_prompt,
    clamp_youtube_tags,
    clean_hashtags,
)
from ai_worker.gemini_thumb import (
    YOUTUBE_HEIGHT,
    YOUTUBE_MAX_BYTES,
    YOUTUBE_WIDTH,
    build_thumbnail_prompt,
    clean_thumb_text,
    save_youtube_ready_thumbnail,
)
from ai_worker.transcribe import load_wav_float32, register_nvidia_dll_paths, run_transcription


def test_clamp_youtube_tags_respects_limit_and_deduplicates() -> None:
    tags = ["#Gameplay", "gameplay", "Queen's Domain", "boss fight", "série pt-br"]
    clamped = clamp_youtube_tags(tags, max_chars=40)
    assert clamped[0] == "Gameplay"
    assert len(set(t.lower() for t in clamped)) == len(clamped)
    assert len(", ".join(clamped)) <= 40


def test_build_seo_prompt_includes_pattern_and_transcript() -> None:
    prompt = build_seo_prompt(
        transcript_text="[00:01:12] Meu Deus, esse chefe me matou em um hit!",
        game_name="Queen's Domain",
        episode_number=4,
        title_pattern="{jogo} #{episodio} - {titulo}",
        game_summary="Um RPG de ação desafiador.",
        extra_instructions="Tom bem humorado.",
    )
    assert "Queen's Domain #4" in prompt
    assert "Um RPG de ação desafiador." in prompt
    assert "Tom bem humorado." in prompt
    assert "[00:01:12]" in prompt


def test_clean_hashtags_removes_malformed_hashes() -> None:
    raw = ["# #QueensDomain", "#", "  gameplay ", "#queensdomain", "RPG_Ação"]
    assert clean_hashtags(raw) == ["#QueensDomain", "#gameplay", "#RPG_Ação"]


def test_youtube_seo_schema_validation() -> None:
    raw = {
        "titles": ["Queen's Domain #4 - O chefe da caverna"],
        "episode_summary": "Resumo do episódio.",
        "tags": ["Queens Domain", "gameplay pt br"],
        "highlight_moments": [
            {
                "timestamp_seconds": 72,
                "timestamp_label": "00:01:12",
                "reason": "Morte inesperada em 1 hit",
                "thumb_text": "#04 UM HIT?!",
                "recommended_expression": "chocado",
            }
        ],
    }
    parsed = YoutubeSeoOutput.model_validate(raw)
    assert parsed.titles[0].startswith("Queen's Domain #4")
    assert parsed.episode_summary == "Resumo do episódio."
    assert parsed.highlight_moments[0].timestamp_seconds == 72


def test_gpu_whisper_end_to_end(tmp_path: Path) -> None:
    wav_path = tmp_path / "tone.wav"
    sr = 16000
    t = np.linspace(0, 1.5, int(sr * 1.5), endpoint=False)
    samples = (np.sin(2 * np.pi * 440 * t) * 16000).astype(np.int16)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(samples.tobytes())

    arr = load_wav_float32(wav_path)
    assert arr.dtype == np.float32
    assert len(arr) == int(sr * 1.5)

    dlls = register_nvidia_dll_paths()
    assert any("cublas" in str(p).lower() for p in dlls)

    events: list[dict] = []
    res = run_transcription(
        wav_path=wav_path,
        model_size="tiny",
        language="pt",
        device="cuda",
        vad_filter=True,
        emit=events.append,
    )
    assert res["device_used"] == "cuda"
    assert res["duration"] >= 1.4
    assert any(e["type"] == "progress" for e in events)


def test_thumbnail_prompt_and_youtube_export(tmp_path: Path) -> None:
    from PIL import Image

    assert clean_thumb_text("#01 CHEFÃO LOGO CEDO?!") == "CHEFÃO LOGO CEDO?!"
    assert clean_thumb_text("EP 5 - O BOSS IMPOSSÍVEL") == "O BOSS IMPOSSÍVEL"
    assert clean_thumb_text("#1") == ""

    prompt = build_thumbnail_prompt(
        game_name="Queen's Domain",
        episode_number=5,
        thumb_text="#05 O BOSS IMPOSSÍVEL",
        expression="chocado",
        has_face_refs=True,
        has_game_frame=True,
        extra_style="Iluminação roxa e laranja",
    )
    assert "ESQUERDA" in prompt
    assert "ZERO TEXTO" in prompt
    assert "ZERO INTERFACE DE JOGO" in prompt
    assert "ZERO MÃOS OU ARMAS" in prompt
    assert "chocado" in prompt
    assert "Iluminação roxa e laranja" in prompt

    # Cria imagem 2000x1125 e valida redimensionamento exato para 1280x720 (< 2MB) + selo Opção C
    img = Image.new("RGB", (2000, 1125), color=(45, 20, 80))
    out = save_youtube_ready_thumbnail(img, tmp_path / "thumb.jpg", episode_number=5)
    assert out.is_file()
    assert out.stat().st_size <= YOUTUBE_MAX_BYTES
    with Image.open(out) as check:
        assert check.size == (YOUTUBE_WIDTH, YOUTUBE_HEIGHT)
        # Verifica que o canto superior direito recebeu a pílula branca (pixels claros presentes)
        crop = check.crop((YOUTUBE_WIDTH - 220, 20, YOUTUBE_WIDTH - 20, 130))
        bright_pixels = sum(1 for r, g, b in crop.getdata() if r > 235 and g > 235 and b > 235)
        assert bright_pixels > 500
