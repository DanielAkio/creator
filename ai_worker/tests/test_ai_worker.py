"""Testes automatizados do Python AI Worker."""

from __future__ import annotations

import wave
from pathlib import Path

import numpy as np

from unittest.mock import MagicMock, patch

from ai_worker.gemini_seo import (
    SeriesInfoOutput,
    YoutubeDescriptionOutput,
    YoutubeMomentsOutput,
    YoutubeTitlesOutput,
    build_seo_description_prompt,
    build_seo_moments_prompt,
    build_seo_title_prompt,
    clamp_youtube_tags,
    clean_hashtags,
    generate_series_info,
    generate_youtube_seo,
    search_steam_cover_url,
)
from ai_worker.gemini_thumb import (
    YOUTUBE_HEIGHT,
    YOUTUBE_MAX_BYTES,
    YOUTUBE_WIDTH,
    build_thumbnail_prompt,
    clean_thumb_text,
    save_youtube_ready_thumbnail,
)
from ai_worker.transcribe import (
    _segment_audio_for_qwen,
    is_qwen3_asr_model,
    load_wav_float32,
    register_nvidia_dll_paths,
    run_transcription,
)


def test_build_seo_prompts_include_context_and_standalone_rules() -> None:
    transcript = "[00:01:12] Meu Deus, esse chefe me matou em um hit!"
    title_prompt = build_seo_title_prompt(
        transcript_text=transcript,
        game_name="Queen's Domain",
        episode_number=4,
        title_pattern="{jogo} #{episodio} - {titulo}",
        game_summary="Um RPG de ação desafiador.",
        extra_instructions="Tom bem humorado.",
    )
    assert "Queen's Domain #4" in title_prompt
    assert "Um RPG de ação desafiador." in title_prompt
    assert "Tom bem humorado." in title_prompt
    assert "[00:01:12]" in title_prompt

    standalone_title_prompt = build_seo_title_prompt(
        transcript_text=transcript,
        game_name="Vídeo avulso",
        episode_number=0,
        title_pattern="{titulo}",
        game_summary="",
    )
    assert "NÃO coloque número de episódio" in standalone_title_prompt

    desc_prompt = build_seo_description_prompt(
        transcript_text=transcript,
        game_name="Queen's Domain",
        episode_number=4,
        game_summary="Um RPG de ação desafiador.",
        extra_instructions="Foco no boss.",
    )
    assert "primeira pessoa" in desc_prompt
    assert "Foco no boss." in desc_prompt
    assert "[00:01:12]" in desc_prompt

    moments_prompt = build_seo_moments_prompt(
        transcript_text=transcript,
        game_name="Queen's Domain",
        episode_number=4,
        game_summary="Um RPG de ação desafiador.",
    )
    assert "timestamp_seconds" in moments_prompt
    assert "[00:01:12]" in moments_prompt

    custom_desc = build_seo_description_prompt(
        transcript_text=transcript,
        game_name="Queen's Domain",
        episode_number=0,
        game_summary="Um RPG.",
        custom_prompt="Resumo de {jogo} #{episodio}",
    )
    assert "(vídeo avulso, sem número de episódio)" in custom_desc
    assert "[00:01:12]" in custom_desc


def test_clean_hashtags_removes_malformed_hashes() -> None:
    raw = ["# #QueensDomain", "#", "  gameplay ", "#queensdomain", "RPG_Ação"]
    assert clean_hashtags(raw) == ["#QueensDomain", "#gameplay", "#RPG_Ação"]


def test_clamp_youtube_tags_respects_limit_and_deduplicates() -> None:
    tags = ["#Gameplay", "gameplay", "Queen's Domain", "boss fight", "série pt-br"]
    clamped = clamp_youtube_tags(tags, max_chars=40)
    assert clamped[0] == "Gameplay"
    assert len(set(t.lower() for t in clamped)) == len(clamped)
    assert len(", ".join(clamped)) <= 40


def test_search_steam_cover_url_prefers_exact_app_and_header_image() -> None:
    import json

    search_payload = {
        "total": 3,
        "items": [
            {"type": "app", "name": "Hollow Knight - Official Soundtrack", "id": 598190},
            {"type": "app", "name": "Hollow Knight", "id": 367520, "tiny_image": "https://example.com/tiny.jpg"},
            {"type": "app", "name": "Hollow Knight: Silksong", "id": 1030300},
        ],
    }
    details_payload = {
        "367520": {
            "success": True,
            "data": {"header_image": "https://shared.akamai.steamstatic.com/steam/apps/367520/header.jpg"},
        }
    }

    class _FakeResp:
        def __init__(self, body: dict) -> None:
            self._data = json.dumps(body).encode("utf-8")

        def read(self) -> bytes:
            return self._data

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def fake_urlopen(req, timeout=8.0):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        if "storesearch" in url:
            return _FakeResp(search_payload)
        if "appdetails?appids=367520" in url:
            return _FakeResp(details_payload)
        raise AssertionError(f"URL inesperada: {url}")

    with patch("ai_worker.gemini_seo.urlopen", side_effect=fake_urlopen):
        url = search_steam_cover_url("hollow knight")
    assert url == "https://shared.akamai.steamstatic.com/steam/apps/367520/header.jpg"


def test_generate_series_info_returns_summary_hashtags_tags_and_cover_url() -> None:
    fake_client = MagicMock()
    resp = MagicMock()
    resp.parsed = SeriesInfoOutput(
        game_summary="Um metroidvania desafiador e atmosférico.",
        hashtags=["#HollowKnight", "GameplayPTBR", "#hollowknight", "#Metroidvania"],
        youtube_tags=["#Hollow Knight", "hollow knight", "gameplay pt-br", "metroidvania", "indie"],
        context_prompt="Hollow Knight, Hallownest, Pale King, Hornet",
    )
    fake_client.models.generate_content.return_value = resp

    with (
        patch("google.genai.Client", return_value=fake_client),
        patch(
            "ai_worker.gemini_seo.search_steam_cover_url",
            return_value="https://shared.akamai.steamstatic.com/steam/apps/367520/header.jpg",
        ),
    ):
        result = generate_series_info(
            api_key="test-key",
            model="gemini-4-hydrogen",
            game_name="Hollow Knight",
        )

    assert result["game_summary"] == "Um metroidvania desafiador e atmosférico."
    assert result["hashtags"] == "#HollowKnight #GameplayPTBR #Metroidvania"
    assert result["youtube_tags"] == "Hollow Knight, gameplay pt-br, metroidvania, indie"
    assert len(result["youtube_tags"]) <= 480
    assert result["context_prompt"] == "Hollow Knight, Hallownest, Pale King, Hornet"
    assert result["cover_url"] == "https://shared.akamai.steamstatic.com/steam/apps/367520/header.jpg"


def test_youtube_seo_schemas_validation() -> None:
    titles_parsed = YoutubeTitlesOutput.model_validate(
        {"titles": ["Queen's Domain #4 - O chefe da caverna"]}
    )
    assert titles_parsed.titles[0].startswith("Queen's Domain #4")

    desc_parsed = YoutubeDescriptionOutput.model_validate(
        {"episode_summary": "Resumo do episódio."}
    )
    assert desc_parsed.episode_summary == "Resumo do episódio."

    moments_parsed = YoutubeMomentsOutput.model_validate(
        {
            "highlight_moments": [
                {
                    "timestamp_seconds": 72,
                    "timestamp_label": "00:01:12",
                    "reason": "Morte inesperada em 1 hit",
                    "thumb_text": "#04 UM HIT?!",
                    "recommended_expression": "chocado",
                }
            ]
        }
    )
    assert moments_parsed.highlight_moments[0].timestamp_seconds == 72


def test_generate_youtube_seo_runs_three_separate_calls_and_omits_tags() -> None:
    seen_schemas: list[type] = []

    def fake_generate_content(*, model, contents, config):
        schema = config.response_schema
        seen_schemas.append(schema)
        resp = MagicMock()
        if schema is YoutubeTitlesOutput:
            resp.parsed = YoutubeTitlesOutput(titles=["Queen's Domain #4 - Chefe difícil"])
        elif schema is YoutubeDescriptionOutput:
            resp.parsed = YoutubeDescriptionOutput(
                episode_summary="Enfrentei o chefe da caverna e quase venci de primeira."
            )
        elif schema is YoutubeMomentsOutput:
            resp.parsed = YoutubeMomentsOutput(
                highlight_moments=[
                    {
                        "timestamp_seconds": 72,
                        "timestamp_label": "00:01:12",
                        "reason": "Morte em 1 hit",
                        "thumb_text": "UM HIT?!",
                        "recommended_expression": "chocado",
                    }
                ]
            )
        else:
            raise AssertionError(f"Schema inesperado: {schema}")
        return resp

    fake_client = MagicMock()
    fake_client.models.generate_content.side_effect = fake_generate_content

    with patch("google.genai.Client", return_value=fake_client):
        result = generate_youtube_seo(
            api_key="test-key",
            model="gemini-4-hydrogen",
            transcript_text="[00:01:12] Morri em um hit!",
            game_name="Queen's Domain",
            episode_number=4,
            title_pattern="{jogo} #{episodio} - {titulo}",
            game_summary="Um RPG de ação desafiador.",
            series_hashtags="#QueensDomain gameplay #RPG #QueensDomain",
            custom_prompt_title="TITULO {jogo} {episodio}",
            custom_prompt_description="DESC {jogo} {episodio}",
            custom_prompt_moments="MOMENTOS {jogo} {episodio}",
        )

    assert len(seen_schemas) == 3
    assert set(seen_schemas) == {
        YoutubeTitlesOutput,
        YoutubeDescriptionOutput,
        YoutubeMomentsOutput,
    }
    assert result["titles"] == ["Queen's Domain #4 - Chefe difícil"]
    assert result["description"] == (
        "Um RPG de ação desafiador.\n\n"
        "Enfrentei o chefe da caverna e quase venci de primeira.\n\n"
        "#QueensDomain #gameplay #RPG"
    )
    assert result["hashtags"] == ["#QueensDomain", "#gameplay", "#RPG"]
    assert len(result["highlight_moments"]) == 1
    assert "tags" not in result
    assert "tags_csv" not in result


def test_qwen3_asr_model_detection_and_segmentation() -> None:
    assert is_qwen3_asr_model("Qwen/Qwen3-ASR-1.7B-hf") is True
    assert is_qwen3_asr_model("Qwen/Qwen3-ASR-0.6B-hf") is True
    assert is_qwen3_asr_model("qwen3-asr") is True
    assert is_qwen3_asr_model("large-v3") is False
    assert is_qwen3_asr_model("large-v3-turbo") is False

    # Áudio vazio -> lista vazia
    assert _segment_audio_for_qwen(np.zeros(0, dtype=np.float32), vad_filter=False) == []

    # Sem VAD -> fatiamento linear em janelas de max_chunk_sec
    audio_35s = np.zeros(35 * 16000, dtype=np.float32)
    spans = _segment_audio_for_qwen(audio_35s, vad_filter=False, max_chunk_sec=20.0)
    assert spans == [(0, 20 * 16000), (20 * 16000, 35 * 16000)]

    # Com VAD mockado -> funde trechos próximos até merge_max_sec
    fake_raw = [
        {"start": 1 * 16000, "end": 5 * 16000},
        {"start": int(5.5 * 16000), "end": 12 * 16000},
        {"start": 15 * 16000, "end": 22 * 16000},
        {"start": int(22.4 * 16000), "end": 34 * 16000},
    ]
    with patch("faster_whisper.vad.get_speech_timestamps", return_value=fake_raw):
        merged = _segment_audio_for_qwen(
            audio_35s,
            vad_filter=True,
            merge_gap_sec=0.8,
            merge_max_sec=15.0,
        )
    assert merged == [
        (1 * 16000, 12 * 16000),
        (15 * 16000, 22 * 16000),
        (int(22.4 * 16000), 34 * 16000),
    ]


def test_gpu_qwen3_asr_end_to_end(tmp_path: Path) -> None:
    wav_path = tmp_path / "tone_qwen.wav"
    sr = 16000
    t = np.linspace(0, 1.5, int(sr * 1.5), endpoint=False)
    samples = (np.sin(2 * np.pi * 440 * t) * 16000).astype(np.int16)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(samples.tobytes())

    events: list[dict] = []
    res = run_transcription(
        wav_path=wav_path,
        model_size="Qwen/Qwen3-ASR-1.7B-hf",
        language="pt",
        device="cuda",
        vad_filter=False,
        emit=events.append,
    )
    assert res["device_used"] == "cuda"
    assert res["compute_type_used"] in ("bfloat16", "float16")
    assert res["duration"] >= 1.4
    assert any(e["type"] == "progress" for e in events)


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
    assert "perfil 3/4" in prompt
    assert "NUNCA olhando para a câmera" in prompt
    assert "olhando diretamente para a câmera" not in prompt
    assert "Caso tenha monstro" in prompt
    assert "Caso tenha paisagem" in prompt
    assert "Caso tenha algum objeto" in prompt
    assert "NÃO INVENTE MONSTROS" in prompt
    assert "cena/inimigo" not in prompt
    assert "destacar ainda mais os inimigos" not in prompt
    assert "ZERO TEXTO" in prompt
    assert "ZERO INTERFACE DE JOGO" in prompt
    assert "ZERO MÃOS OU ARMAS" in prompt
    assert "chocado" in prompt
    assert "Iluminação roxa e laranja" in prompt

    prompt_no_frame = build_thumbnail_prompt(
        game_name="Queen's Domain",
        episode_number=5,
        thumb_text="",
        expression="surpreso",
        has_face_refs=True,
        has_game_frame=False,
    )
    assert "principal monstro" not in prompt_no_frame
    assert "NÃO INVENTE MONSTROS" in prompt_no_frame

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
