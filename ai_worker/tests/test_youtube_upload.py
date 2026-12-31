"""Testes unitários para o módulo youtube_upload."""

from __future__ import annotations

import json
from pathlib import Path

import httplib2
import pytest
from google.auth import exceptions as auth_exceptions
from googleapiclient.errors import HttpError

from ai_worker.drive_sync import DRIVE_APPDATA_SCOPE, DRIVE_SCOPES
from ai_worker.youtube_upload import (
    SCOPES,
    YOUTUBE_SCOPES,
    build_playlist_body,
    build_video_body,
    create_youtube_playlist,
    disconnect_youtube_account,
    estimate_next_episode,
    extract_episode_number,
    get_youtube_status,
    load_credentials_detailed,
    sanitize_youtube_tags,
    validate_client_secret_file,
)


def test_sanitize_youtube_tags_cleans_dedupes_and_limits() -> None:
    assert sanitize_youtube_tags(None) == []
    assert sanitize_youtube_tags("  , , ") == []

    tags = sanitize_youtube_tags("Elden Ring, elden ring,  <RPG> ,gameplay pt-br,  acao  ")
    assert tags == ["Elden Ring", "RPG", "gameplay pt-br", "acao"]

    long_raw = ", ".join(f"tagnumero{i:03d} gameplay" for i in range(60))
    limited = sanitize_youtube_tags(long_raw)
    assert len(limited) > 0
    total_cost = sum(len(t) + (2 if " " in t else 0) for t in limited) + max(0, len(limited) - 1)
    assert total_cost <= 500


def test_build_video_body_forces_private_and_clamps_fields() -> None:
    with pytest.raises(ValueError):
        build_video_body("   ", "desc", "rpg")

    body = build_video_body(
        title="A" * 150,
        description="B" * 6000,
        tags="rpg, soulslike",
        category_id="20",
        language="pt-BR",
        made_for_kids=False,
    )
    assert len(body["snippet"]["title"]) == 100
    assert len(body["snippet"]["description"]) == 5000
    assert body["snippet"]["categoryId"] == "20"
    assert body["snippet"]["defaultLanguage"] == "pt-BR"
    assert body["snippet"]["defaultAudioLanguage"] == "pt-BR"
    assert body["snippet"]["tags"] == ["rpg", "soulslike"]
    assert body["status"]["privacyStatus"] == "private"
    assert body["status"]["selfDeclaredMadeForKids"] is False


def test_validate_client_secret_file(tmp_path: Path) -> None:
    valid_installed = tmp_path / "installed.json"
    valid_installed.write_text(
        json.dumps({"installed": {"client_id": "id-1", "client_secret": "sec-1"}}),
        encoding="utf-8",
    )
    validate_client_secret_file(valid_installed)

    valid_web = tmp_path / "web.json"
    valid_web.write_text(
        json.dumps({"web": {"client_id": "id-2", "client_secret": "sec-2"}}),
        encoding="utf-8",
    )
    validate_client_secret_file(valid_web)

    invalid = tmp_path / "invalid.json"
    invalid.write_text(json.dumps({"other": {}}), encoding="utf-8")
    with pytest.raises(ValueError):
        validate_client_secret_file(invalid)

    missing_fields = tmp_path / "missing.json"
    missing_fields.write_text(json.dumps({"installed": {"client_id": ""}}), encoding="utf-8")
    with pytest.raises(ValueError):
        validate_client_secret_file(missing_fields)


def test_get_youtube_status_when_missing_files(tmp_path: Path) -> None:
    status = get_youtube_status(tmp_path / "no_secret.json", tmp_path / "no_token.json")
    assert status == {
        "has_client_secret": False,
        "connected": False,
        "drive_connected": False,
    }


def test_youtube_and_drive_scopes_are_strictly_separated() -> None:
    # Regressão crítica: misturar drive.appdata em youtube_upload.SCOPES causa
    # `servicerestricted` ao autenticar um Canal de Marca (Brand Account).
    assert DRIVE_APPDATA_SCOPE not in SCOPES
    assert SCOPES == YOUTUBE_SCOPES
    assert DRIVE_SCOPES == [DRIVE_APPDATA_SCOPE]


def test_load_credentials_detailed_expired_and_offline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = tmp_path / "token.json"
    token.write_text("{}", encoding="utf-8")

    class FakeCreds:
        valid = False
        expired = True
        refresh_token = "rt"
        scopes = list(SCOPES)

        def __init__(self, exc: Exception):
            self._exc = exc

        def refresh(self, _req) -> None:
            raise self._exc

    monkeypatch.setattr(
        "ai_worker.youtube_upload.Credentials.from_authorized_user_file",
        lambda _p: FakeCreds(auth_exceptions.RefreshError("invalid_grant")),
    )
    creds, meta = load_credentials_detailed(token)
    assert creds is None
    assert meta.get("token_expired") is True
    assert "7 dias" in meta.get("error", "")

    monkeypatch.setattr(
        "ai_worker.youtube_upload.Credentials.from_authorized_user_file",
        lambda _p: FakeCreds(auth_exceptions.TransportError("offline")),
    )
    creds2, meta2 = load_credentials_detailed(token)
    assert creds2 is None
    assert meta2.get("offline") is True
    assert "Sem conexão" in meta2.get("error", "")


def test_get_youtube_status_tracks_independent_tokens_and_drive_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    secret = tmp_path / "client_secret.json"
    yt_token = tmp_path / "youtube_token.json"
    drive_token = tmp_path / "drive_token.json"
    secret.write_text("{}", encoding="utf-8")

    class FakeRequest:
        def __init__(self, payload: dict):
            self._payload = payload

        def execute(self) -> dict:
            return self._payload

    class FakeChannels:
        def list(self, *, part: str, mine: bool):
            return FakeRequest(
                {
                    "items": [
                        {
                            "id": "UC123",
                            "snippet": {
                                "title": "Meu Canal de Marca",
                                "customUrl": "@meucanal",
                                "thumbnails": {"default": {"url": "https://img/a.png"}},
                            },
                        }
                    ]
                }
            )

    class FakeYoutube:
        def channels(self):
            return FakeChannels()

    class CredsYoutube:
        valid = True
        expired = False
        refresh_token = "rt-yt"
        scopes = list(YOUTUBE_SCOPES)

    class CredsDrive:
        valid = True
        expired = False
        refresh_token = "rt-drive"
        scopes = list(DRIVE_SCOPES)

    class FakeDriveOk:
        def about(self):
            class About:
                def get(self, *, fields: str):
                    assert "emailAddress" in fields
                    return FakeRequest(
                        {"user": {"emailAddress": "criador@gmail.com", "displayName": "Criador"}}
                    )

            return About()

        def files(self):
            class Files:
                def list(self, **kwargs):
                    assert kwargs["spaces"] == "appDataFolder"
                    return FakeRequest({"files": []})

            return Files()

    monkeypatch.setattr(
        "ai_worker.youtube_upload._build_youtube_service",
        lambda _creds: FakeYoutube(),
    )
    monkeypatch.setattr(
        "ai_worker.drive_sync._build_drive_service",
        lambda _creds: FakeDriveOk(),
    )

    def fake_load(path: Path):
        if path == yt_token and yt_token.is_file():
            return CredsYoutube(), {}
        if path == drive_token and drive_token.is_file():
            return CredsDrive(), {}
        return None, {}

    monkeypatch.setattr("ai_worker.youtube_upload.load_credentials_detailed", fake_load)

    # 1. YouTube conectado + Drive desconectado
    yt_token.write_text("{}", encoding="utf-8")
    st_yt_only = get_youtube_status(secret, yt_token, drive_token)
    assert st_yt_only["connected"] is True
    assert st_yt_only["drive_connected"] is False

    # 2. Ambos conectados independentemente
    drive_token.write_text("{}", encoding="utf-8")
    st_both = get_youtube_status(secret, yt_token, drive_token)
    assert st_both["connected"] is True
    assert st_both["channel_title"] == "Meu Canal de Marca"
    assert st_both["drive_connected"] is True
    assert st_both["drive_email"] == "criador@gmail.com"

    # 3. Desconectar YouTube revoga token (mockado) e mantém Drive conectado!
    revoked_calls: list[Path] = []
    monkeypatch.setattr(
        "ai_worker.youtube_upload.revoke_google_token_file",
        lambda p: revoked_calls.append(p) or True,
    )
    st_drive_only = disconnect_youtube_account(secret, yt_token, drive_token)
    assert revoked_calls == [yt_token]
    assert st_drive_only["connected"] is False
    assert st_drive_only["drive_connected"] is True
    assert not yt_token.exists()
    assert drive_token.exists()

    # 4. Drive API disabled -> mensagem acionável de 403 accessNotConfigured
    disabled_body = json.dumps(
        {
            "error": {
                "code": 403,
                "message": "Google Drive API has not been used in project 123 before or it is disabled.",
                "errors": [{"reason": "accessNotConfigured"}],
            }
        }
    ).encode("utf-8")
    http_err = HttpError(httplib2.Response({"status": "403"}), disabled_body)

    class FakeDriveDisabled:
        def about(self):
            class About:
                def get(self, *, fields: str):
                    class ErrReq:
                        def execute(self):
                            raise http_err

                    return ErrReq()

            return About()

    monkeypatch.setattr(
        "ai_worker.drive_sync._build_drive_service",
        lambda _creds: FakeDriveDisabled(),
    )
    st_disabled = get_youtube_status(secret, yt_token, drive_token)
    assert st_disabled["connected"] is False
    assert st_disabled["drive_connected"] is False
    assert "Google Drive API não está ativada" in st_disabled["drive_error"]

    # 5. Drive token expirado -> drive_token_expired
    def fake_load_expired(path: Path):
        if path == drive_token:
            return None, {"token_expired": True, "error": "Sessão expirada."}
        return None, {}

    monkeypatch.setattr("ai_worker.youtube_upload.load_credentials_detailed", fake_load_expired)
    st_expired = get_youtube_status(secret, yt_token, drive_token)
    assert st_expired["drive_connected"] is False
    assert st_expired["drive_token_expired"] is True


def test_build_playlist_body_validates_and_clamps() -> None:
    with pytest.raises(ValueError):
        build_playlist_body("   ")

    with pytest.raises(ValueError):
        build_playlist_body("Meu Jogo", privacy_status="friends")

    body = build_playlist_body("A" * 200, description="B" * 6000)
    assert len(body["snippet"]["title"]) == 150
    assert len(body["snippet"]["description"]) == 5000
    assert body["snippet"]["defaultLanguage"] == "pt-BR"
    assert body["status"]["privacyStatus"] == "public"


def test_create_youtube_playlist_calls_api_and_returns_playlist(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    secret = tmp_path / "client_secret.json"
    token = tmp_path / "token.json"
    secret.write_text("{}", encoding="utf-8")

    captured: dict = {}

    class FakeInsertRequest:
        def execute(self) -> dict:
            return {"id": "PL123", "snippet": {"title": "Queen's Domain"}}

    class FakePlaylistsResource:
        def insert(self, *, part: str, body: dict) -> FakeInsertRequest:
            captured["part"] = part
            captured["body"] = body
            return FakeInsertRequest()

    class FakeYoutubeService:
        def playlists(self) -> FakePlaylistsResource:
            return FakePlaylistsResource()

    monkeypatch.setattr("ai_worker.youtube_upload.load_credentials", lambda _path: object())
    monkeypatch.setattr(
        "ai_worker.youtube_upload._build_youtube_service",
        lambda _creds: FakeYoutubeService(),
    )

    result = create_youtube_playlist(
        secret,
        token,
        title="Queen's Domain",
        description="RPG sombrio de ação.",
        privacy_status="public",
    )

    assert captured == {
        "part": "snippet,status",
        "body": {
            "snippet": {
                "title": "Queen's Domain",
                "description": "RPG sombrio de ação.",
                "defaultLanguage": "pt-BR",
            },
            "status": {
                "privacyStatus": "public",
            },
        },
    }
    assert result == {
        "id": "PL123",
        "title": "Queen's Domain",
        "item_count": 0,
        "thumbnail_url": "",
    }


def test_extract_episode_number_handles_patterns_and_avoids_false_positives() -> None:
    assert extract_episode_number("Elden Ring #1 - Começando") == 1
    assert extract_episode_number("Elden Ring #04 - Chefe") == 4
    assert extract_episode_number("Hollow Knight Ep. 5 - Caverna") == 5
    assert extract_episode_number("Baldur's Gate 3 Episódio 12 - Ato 2") == 12
    assert extract_episode_number("Resident Evil 4 - Parte 7") == 7
    assert extract_episode_number("Cyberpunk 2077 #2 - Missão") == 2
    assert extract_episode_number("God of War (2018) - Trailer") is None
    assert extract_episode_number("Resident Evil 4 - Review") is None
    assert (
        extract_episode_number(
            "Meu Jogo - 09 - Final",
            game_name="Meu Jogo",
            title_pattern="{jogo} - {episodio} - {titulo}",
        )
        == 9
    )


def test_estimate_next_episode_from_playlist_and_uploads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    secret = tmp_path / "client_secret.json"
    token = tmp_path / "token.json"
    secret.write_text("{}", encoding="utf-8")

    monkeypatch.setattr("ai_worker.youtube_upload.load_credentials", lambda _path: object())

    def make_service(pages_by_playlist: dict[str, list[str]], uploads_id: str = "UU123"):
        class FakeRequest:
            def __init__(self, payload: dict):
                self._payload = payload

            def execute(self) -> dict:
                return self._payload

        class FakePlaylistItems:
            def list(self, *, part: str, playlistId: str, maxResults: int, pageToken=None):
                titles = pages_by_playlist.get(playlistId, [])
                return FakeRequest(
                    {"items": [{"snippet": {"title": t}} for t in titles]}
                )

        class FakeChannels:
            def list(self, *, part: str, mine: bool):
                return FakeRequest(
                    {
                        "items": [
                            {
                                "contentDetails": {
                                    "relatedPlaylists": {"uploads": uploads_id}
                                }
                            }
                        ]
                    }
                )

        class FakeService:
            def playlistItems(self):
                return FakePlaylistItems()

            def channels(self):
                return FakeChannels()

        return FakeService()

    # 1. Playlist with gap (#1, #2, #4 -> 5)
    monkeypatch.setattr(
        "ai_worker.youtube_upload._build_youtube_service",
        lambda _creds: make_service(
            {
                "PL1": [
                    "Queen's Domain #1 - Inicio",
                    "Deleted video",
                    "Queen's Domain #2 - Castelo",
                    "Queen's Domain #4 - Chefe",
                ]
            }
        ),
    )
    res1 = estimate_next_episode(secret, token, "Queen's Domain", playlist_id="PL1")
    assert res1 == {
        "next_episode": 5,
        "last_episode": 4,
        "last_video_title": "Queen's Domain #4 - Chefe",
        "source": "playlist",
        "matched_videos": 3,
    }

    # 2. Empty playlist -> 1
    monkeypatch.setattr(
        "ai_worker.youtube_upload._build_youtube_service",
        lambda _creds: make_service({"PL_EMPTY": ["Private video"]}),
    )
    res2 = estimate_next_episode(secret, token, "Novo Jogo", playlist_id="PL_EMPTY")
    assert res2 == {
        "next_episode": 1,
        "last_episode": None,
        "last_video_title": None,
        "source": "playlist",
        "matched_videos": 0,
    }

    # 3. Non-numbered videos in playlist -> len + 1
    monkeypatch.setattr(
        "ai_worker.youtube_upload._build_youtube_service",
        lambda _creds: make_service({"PL_NO_NUM": ["Intro", "Gameplay"]}),
    )
    res3 = estimate_next_episode(secret, token, "Outro", playlist_id="PL_NO_NUM")
    assert res3 == {
        "next_episode": 3,
        "last_episode": None,
        "last_video_title": "Gameplay",
        "source": "playlist",
        "matched_videos": 2,
    }

    # 4. No playlist -> falls back to channel uploads filtered by normalized game_name
    monkeypatch.setattr(
        "ai_worker.youtube_upload._build_youtube_service",
        lambda _creds: make_service(
            {
                "UU123": [
                    "Queens Domain #3 - Boss",
                    "Outro Jogo #10 - Nada a ver",
                    "Queen’s Domain #1 - Começo",
                ]
            }
        ),
    )
    res4 = estimate_next_episode(secret, token, "Queens Domain", playlist_id=None)
    assert res4 == {
        "next_episode": 4,
        "last_episode": 3,
        "last_video_title": "Queens Domain #3 - Boss",
        "source": "channel_uploads",
        "matched_videos": 1,
    }


def test_revoke_google_token_file_posts_refresh_token_and_tolerates_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ai_worker.youtube_upload import revoke_google_token_file

    missing = tmp_path / "missing_token.json"
    assert revoke_google_token_file(missing) is False

    token_file = tmp_path / "youtube_token.json"
    token_file.write_text(
        json.dumps({"token": "access-123", "refresh_token": "refresh-456"}),
        encoding="utf-8",
    )

    captured: dict = {}

    class FakeResp:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def fake_urlopen(req, timeout=5.0):
        captured["url"] = req.full_url
        captured["method"] = req.get_method()
        captured["data"] = req.data
        captured["timeout"] = timeout
        return FakeResp()

    monkeypatch.setattr("ai_worker.youtube_upload.urlopen", fake_urlopen)
    assert revoke_google_token_file(token_file) is True
    assert captured["url"] == "https://oauth2.googleapis.com/revoke"
    assert captured["method"] == "POST"
    assert b"token=refresh-456" in captured["data"]

    def failing_urlopen(_req, timeout=5.0):
        raise OSError("offline")

    monkeypatch.setattr("ai_worker.youtube_upload.urlopen", failing_urlopen)
    assert revoke_google_token_file(token_file) is False
