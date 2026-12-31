"""Testes unitários e ponta a ponta (Drive v3 em memória) para drive_sync."""

from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
from typing import Any

import pytest

from ai_worker.drive_sync import (
    CONFIG_REMOTE_NAME,
    extract_referenced_assets,
    merge_configs,
    normalize_portable_path,
    portable_to_remote_name,
    remote_to_portable_name,
    sync_app_data,
)
from ai_worker.youtube_upload import SCOPES


class FakeAppDataStore:
    """Simula a API Google Drive v3 `appDataFolder` em memória com rastreamento de ordem."""

    def __init__(self, email: str = "criador@gmail.com") -> None:
        self.email = email
        self.files: dict[str, dict[str, Any]] = {}
        self.blobs: dict[str, bytes] = {}
        self.upload_order: list[str] = []
        self.deleted_names: list[str] = []
        self._seq = 0

    def _next_id(self) -> str:
        self._seq += 1
        return f"file_{self._seq}"

    def _md5(self, data: bytes) -> str:
        return hashlib.md5(data).hexdigest()

    def build_service(self):
        store = self

        class FakeRequest:
            def __init__(self, fn):
                self._fn = fn

            def execute(self):
                return self._fn()

        class FakeAbout:
            def get(self, *, fields: str):
                assert "emailAddress" in fields
                return FakeRequest(
                    lambda: {"user": {"emailAddress": store.email, "displayName": "Criador"}}
                )

        class FakeFiles:
            def list(self, *, spaces: str, pageSize: int = 1000, pageToken=None, fields: str = ""):
                assert spaces == "appDataFolder"
                return FakeRequest(lambda: {"files": list(store.files.values())})

            def get_media(self, *, fileId: str):
                return ("media", fileId)

            def create(self, *, body: dict, media_body: Any, fields: str = ""):
                assert body.get("parents") == ["appDataFolder"]
                name = body["name"]
                data = media_body._fd.getvalue() if hasattr(media_body, "_fd") else media_body.getbytes(0, media_body.size())

                def _do():
                    fid = store._next_id()
                    meta = {
                        "id": fid,
                        "name": name,
                        "md5Checksum": store._md5(data),
                        "size": str(len(data)),
                        "modifiedTime": f"2026-12-31T22:00:{store._seq:02d}Z",
                    }
                    store.files[fid] = meta
                    store.blobs[fid] = data
                    store.upload_order.append(name)
                    return meta

                return FakeRequest(_do)

            def update(self, *, fileId: str, media_body: Any, fields: str = ""):
                data = media_body._fd.getvalue() if hasattr(media_body, "_fd") else media_body.getbytes(0, media_body.size())

                def _do():
                    meta = store.files[fileId]
                    meta["md5Checksum"] = store._md5(data)
                    meta["size"] = str(len(data))
                    store._seq += 1
                    meta["modifiedTime"] = f"2026-12-31T22:00:{store._seq:02d}Z"
                    store.blobs[fileId] = data
                    store.upload_order.append(meta["name"])
                    return meta

                return FakeRequest(_do)

            def delete(self, *, fileId: str):
                def _do():
                    meta = store.files.pop(fileId, None)
                    store.blobs.pop(fileId, None)
                    if meta:
                        store.deleted_names.append(meta["name"])
                    return {}

                return FakeRequest(_do)

        class FakeDriveService:
            def about(self):
                return FakeAbout()

            def files(self):
                return FakeFiles()

        return FakeDriveService()


class FakeDownloader:
    def __init__(self, store: FakeAppDataStore, buf: io.BytesIO, request: tuple[str, str]):
        _, file_id = request
        self._buf = buf
        self._data = store.blobs[file_id]

    def next_chunk(self):
        self._buf.write(self._data)
        return None, True


def _setup_auth(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, store: FakeAppDataStore):
    secret = tmp_path / "youtube_client_secret.json"
    token = tmp_path / "youtube_token.json"
    secret.write_text("{}", encoding="utf-8")
    token.write_text("{}", encoding="utf-8")

    class FakeCreds:
        valid = True
        expired = False
        refresh_token = "rt"
        scopes = list(SCOPES)

    monkeypatch.setattr(
        "ai_worker.youtube_upload.load_credentials_detailed",
        lambda _p: (FakeCreds(), {}),
    )
    monkeypatch.setattr(
        "ai_worker.drive_sync._build_drive_service",
        lambda _creds: store.build_service(),
    )
    monkeypatch.setattr(
        "ai_worker.drive_sync.MediaIoBaseDownload",
        lambda buf, req: FakeDownloader(store, buf, req),
    )
    return secret, token


def test_path_portability_and_traversal_rejection() -> None:
    assert (
        normalize_portable_path(r"C:\Users\danie\AppData\Roaming\CreatorConsole\series_covers\c1.png")
        == "series_covers/c1.png"
    )
    assert (
        normalize_portable_path(r"face_refs\f1.jpg") == "face_refs/f1.jpg"
    )
    assert normalize_portable_path("./face_refs/expr_1.webp") == "face_refs/expr_1.webp"
    assert normalize_portable_path("series_covers/../secret.json") == "series_covers/../secret.json"
    assert portable_to_remote_name("series_covers/../secret.json") is None
    assert portable_to_remote_name("series_covers/c1.png") == "series_covers__c1.png"
    assert remote_to_portable_name("face_refs__f1.jpg") == "face_refs/f1.jpg"
    assert remote_to_portable_name("face_refs__..evil.jpg") is None
    assert remote_to_portable_name("config.json") is None

    refs = extract_referenced_assets(
        {
            "series": [{"id": "1", "cover_path": r"C:\old\series_covers\cover.jpg"}],
            "face_refs": ["face_refs/a.png", "D:/external/ignore.png"],
            "face_expressions": [{"id": "e1", "path": "face_refs/e1.png"}],
        }
    )
    assert refs == {"series_covers/cover.jpg", "face_refs/a.png", "face_refs/e1.png"}


def test_sync_first_push_assets_before_config_and_dedup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FakeAppDataStore()
    secret, token = _setup_auth(tmp_path, monkeypatch, store)
    pc_a = tmp_path / "pc_a"
    (pc_a / "series_covers").mkdir(parents=True)
    (pc_a / "face_refs").mkdir(parents=True)
    (pc_a / "series_covers" / "cover_1.png").write_bytes(b"PNG-COVER-1")
    (pc_a / "face_refs" / "face_1.jpg").write_bytes(b"JPG-FACE-1")

    cfg_a = {
        "settings": {"gemini_api_key": "AIza-SECRET-KEY", "gemini_text_model": "gemini-4-hydrogen"},
        "series": [{"id": "s1", "game_name": "Elden Ring", "cover_path": "series_covers/cover_1.png"}],
        "face_refs": ["face_refs/face_1.jpg"],
        "face_expressions": [],
        "updated_at_ms": 1000,
    }
    (pc_a / "config.json").write_text(json.dumps(cfg_a), encoding="utf-8")

    res = sync_app_data(secret, token, pc_a, mode="auto")
    assert res["action"] == "pushed"
    assert res["uploaded_assets"] == 2
    assert res["drive_email"] == "criador@gmail.com"
    # Assets devem subir ANTES do config.json
    assert store.upload_order == [
        "face_refs__face_1.jpg",
        "series_covers__cover_1.png",
        CONFIG_REMOTE_NAME,
    ]
    # Nunca envia client_secret, token ou sync_state para o Drive
    remote_names = {m["name"] for m in store.files.values()}
    assert "youtube_client_secret.json" not in remote_names
    assert "youtube_token.json" not in remote_names
    assert "sync_state.json" not in remote_names

    # Verifica que gemini_api_key foi salvo na nuvem
    remote_cfg_meta = next(m for m in store.files.values() if m["name"] == CONFIG_REMOTE_NAME)
    remote_cfg = json.loads(store.blobs[remote_cfg_meta["id"]].decode("utf-8"))
    assert remote_cfg["settings"]["gemini_api_key"] == "AIza-SECRET-KEY"

    # Re-execução sem mudanças deve ser up_to_date e sem reupload (MD5 dedup)
    store.upload_order.clear()
    res2 = sync_app_data(secret, token, pc_a, mode="auto")
    assert res2["action"] == "up_to_date"
    assert res2["uploaded_assets"] == 0
    assert res2["downloaded_assets"] == 0
    assert store.upload_order == []


def test_sync_fresh_pc_pull_and_orphan_cleanup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FakeAppDataStore()
    secret, token = _setup_auth(tmp_path, monkeypatch, store)

    # PC A publica dados iniciais
    pc_a = tmp_path / "pc_a"
    (pc_a / "series_covers").mkdir(parents=True)
    (pc_a / "series_covers" / "cover_1.png").write_bytes(b"COVER-A")
    (pc_a / "config.json").write_text(
        json.dumps(
            {
                "settings": {"gemini_api_key": "AIza-SYNCED"},
                "series": [{"id": "s1", "game_name": "Hollow Knight", "cover_path": "series_covers/cover_1.png"}],
                "face_refs": [],
                "face_expressions": [],
                "updated_at_ms": 2000,
            }
        ),
        encoding="utf-8",
    )
    sync_app_data(secret, token, pc_a, mode="auto")

    # PC B novo (vazio) puxa tudo incluindo gemini_api_key e capa
    pc_b = tmp_path / "pc_b"
    pc_b.mkdir(parents=True)
    res_b = sync_app_data(secret, token, pc_b, mode="auto")
    assert res_b["action"] == "pulled"
    assert res_b["downloaded_assets"] == 1
    assert (pc_b / "series_covers" / "cover_1.png").read_bytes() == b"COVER-A"
    cfg_b = json.loads((pc_b / "config.json").read_text(encoding="utf-8"))
    assert cfg_b["settings"]["gemini_api_key"] == "AIza-SYNCED"
    assert cfg_b["series"][0]["game_name"] == "Hollow Knight"

    # PC A remove a série e sua capa -> Drive remove órfão remoto
    (pc_a / "config.json").write_text(
        json.dumps(
            {
                "settings": {"gemini_api_key": "AIza-SYNCED"},
                "series": [],
                "face_refs": [],
                "face_expressions": [],
                "updated_at_ms": 3000,
            }
        ),
        encoding="utf-8",
    )
    res_a2 = sync_app_data(secret, token, pc_a, mode="auto")
    assert res_a2["action"] == "pushed"
    assert res_a2["removed_remote_assets"] == 1
    assert "series_covers__cover_1.png" in store.deleted_names

    # PC B sincroniza -> baixa atualização e remove capa órfã local
    res_b2 = sync_app_data(secret, token, pc_b, mode="auto")
    assert res_b2["action"] == "pulled"
    assert res_b2["removed_local_assets"] == 1
    assert not (pc_b / "series_covers" / "cover_1.png").exists()


def test_sync_divergent_edits_merge_without_data_loss(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = FakeAppDataStore()
    secret, token = _setup_auth(tmp_path, monkeypatch, store)

    pc_a = tmp_path / "pc_a"
    pc_b = tmp_path / "pc_b"
    (pc_a / "face_refs").mkdir(parents=True)
    (pc_b / "face_refs").mkdir(parents=True)
    (pc_a / "face_refs" / "a.png").write_bytes(b"FACE-A")
    (pc_b / "face_refs" / "b.png").write_bytes(b"FACE-B")

    # Primeiro sync em PC A com série S1 e chave
    (pc_a / "config.json").write_text(
        json.dumps(
            {
                "settings": {"gemini_api_key": "AIza-KEY-A"},
                "series": [{"id": "s1", "game_name": "Game A", "cover_path": ""}],
                "face_refs": ["face_refs/a.png"],
                "face_expressions": [],
                "updated_at_ms": 1000,
            }
        ),
        encoding="utf-8",
    )
    sync_app_data(secret, token, pc_a, mode="auto")

    # PC B já tinha dados próprios offline (first-connect com ambos populados)
    (pc_b / "config.json").write_text(
        json.dumps(
            {
                "settings": {"gemini_api_key": ""},
                "series": [{"id": "s2", "game_name": "Game B", "cover_path": ""}],
                "face_refs": ["face_refs/b.png"],
                "face_expressions": [],
                "updated_at_ms": 2000,
            }
        ),
        encoding="utf-8",
    )
    res_merge = sync_app_data(secret, token, pc_b, mode="auto")
    assert res_merge["action"] == "merged"
    assert res_merge["downloaded_assets"] == 1
    assert res_merge["uploaded_assets"] == 1

    merged_b = json.loads((pc_b / "config.json").read_text(encoding="utf-8"))
    ids = {s["id"] for s in merged_b["series"]}
    assert ids == {"s1", "s2"}
    assert set(merged_b["face_refs"]) == {"face_refs/a.png", "face_refs/b.png"}
    # Mesmo sendo mais novo com chave vazia, preserva a chave não-vazia do lado mais antigo
    assert merged_b["settings"]["gemini_api_key"] == "AIza-KEY-A"
    assert (pc_b / "face_refs" / "a.png").read_bytes() == b"FACE-A"
    assert (pc_b / "face_refs" / "b.png").read_bytes() == b"FACE-B"


def test_merge_configs_newer_wins_for_matching_id() -> None:
    older = {
        "settings": {"gemini_api_key": "old-key", "default_game_track": 2},
        "series": [{"id": "s1", "game_name": "Old Name", "cover_path": ""}],
        "face_refs": ["face_refs/f1.jpg"],
        "face_expressions": [{"id": "e1", "label": "Old", "path": "face_refs/e1.jpg"}],
        "updated_at_ms": 100,
    }
    newer = {
        "settings": {"gemini_api_key": "new-key", "default_game_track": 4},
        "series": [{"id": "s1", "game_name": "New Name", "cover_path": ""}],
        "face_refs": ["face_refs/f2.jpg"],
        "face_expressions": [{"id": "e1", "label": "New", "path": "face_refs/e1.jpg"}],
        "updated_at_ms": 200,
    }
    merged = merge_configs(older, newer, now_ms=300)
    assert merged["settings"]["gemini_api_key"] == "new-key"
    assert merged["settings"]["default_game_track"] == 4
    assert merged["series"] == [{"id": "s1", "game_name": "New Name", "cover_path": ""}]
    assert merged["face_expressions"][0]["label"] == "New"
    assert merged["face_refs"] == ["face_refs/f2.jpg", "face_refs/f1.jpg"]
    assert merged["updated_at_ms"] == 300
