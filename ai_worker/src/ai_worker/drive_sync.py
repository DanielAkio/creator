"""Sincronização portátil de configurações e assets via Google Drive appDataFolder."""

from __future__ import annotations

import hashlib
import io
import json
import mimetypes
import os
import time
import uuid
from copy import deepcopy
from pathlib import Path
from typing import Any

import httplib2
from google.auth import exceptions as auth_exceptions
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaInMemoryUpload, MediaIoBaseDownload

DRIVE_APPDATA_SCOPE = "https://www.googleapis.com/auth/drive.appdata"
DRIVE_SCOPES = [DRIVE_APPDATA_SCOPE]

CONFIG_REMOTE_NAME = "config.json"
SYNC_STATE_FILENAME = "sync_state.json"
ASSET_DIRS = ("series_covers", "face_refs")
REMOTE_SEP = "__"


def has_drive_appdata_scope(creds: Any) -> bool:
    """Retorna True se o token OAuth do Drive possui o escopo drive.appdata."""
    scopes = getattr(creds, "scopes", None)
    if not scopes:
        return False
    return DRIVE_APPDATA_SCOPE in set(scopes)


def _now_epoch_ms() -> int:
    return int(time.time() * 1000)


def _is_safe_asset_filename(name: str) -> bool:
    return (
        bool(name)
        and name not in (".", "..")
        and ".." not in name
        and "/" not in name
        and "\\" not in name
        and "\x00" not in name
    )


def normalize_portable_path(raw: str | None) -> str:
    """Normaliza caminhos locais/relativos para `series_covers/<nome>` ou `face_refs/<nome>`."""
    trimmed = str(raw or "").strip()
    if not trimmed:
        return ""

    normalized = trimmed.replace("\\", "/")
    stripped = normalized[2:] if normalized.startswith("./") else normalized
    stripped_lower = stripped.lower()

    for directory in ASSET_DIRS:
        prefix = f"{directory}/"
        if stripped_lower.startswith(prefix):
            rest = stripped[len(prefix) :]
            if _is_safe_asset_filename(rest):
                return f"{directory}/{rest}"
            return trimmed

    norm_lower = normalized.lower()
    for directory in ASSET_DIRS:
        marker = f"/{directory}/"
        pos = norm_lower.rfind(marker)
        if pos != -1:
            rest = normalized[pos + len(marker) :]
            if _is_safe_asset_filename(rest):
                return f"{directory}/{rest}"

    return trimmed


def _is_portable_asset(path_str: str) -> bool:
    for directory in ASSET_DIRS:
        prefix = f"{directory}/"
        if path_str.startswith(prefix):
            rest = path_str[len(prefix) :]
            return _is_safe_asset_filename(rest)
    return False


def portable_to_remote_name(rel_path: str) -> str | None:
    """Converte `series_covers/cover_1.png` em `series_covers__cover_1.png`."""
    portable = normalize_portable_path(rel_path)
    if not _is_portable_asset(portable):
        return None
    directory, filename = portable.split("/", 1)
    return f"{directory}{REMOTE_SEP}{filename}"


def remote_to_portable_name(remote_name: str) -> str | None:
    """Converte `series_covers__cover_1.png` em `series_covers/cover_1.png`."""
    name = str(remote_name or "").strip()
    for directory in ASSET_DIRS:
        prefix = f"{directory}{REMOTE_SEP}"
        if name.startswith(prefix):
            filename = name[len(prefix) :]
            if _is_safe_asset_filename(filename):
                return f"{directory}/{filename}"
    return None


def normalize_config_dict(config_data: dict[str, Any]) -> dict[str, Any]:
    """Clona e normaliza todos os caminhos de assets de um config.json para formato portátil."""
    data = deepcopy(config_data) if isinstance(config_data, dict) else {}

    series_list = data.get("series")
    if isinstance(series_list, list):
        for item in series_list:
            if isinstance(item, dict):
                item["cover_path"] = normalize_portable_path(item.get("cover_path"))
    else:
        data["series"] = []

    face_refs = data.get("face_refs")
    if isinstance(face_refs, list):
        data["face_refs"] = [normalize_portable_path(p) for p in face_refs if str(p or "").strip()]
    else:
        data["face_refs"] = []

    expressions = data.get("face_expressions")
    if isinstance(expressions, list):
        for item in expressions:
            if isinstance(item, dict):
                item["path"] = normalize_portable_path(item.get("path"))
    else:
        data["face_expressions"] = []

    if not isinstance(data.get("settings"), dict):
        data["settings"] = {}

    try:
        data["updated_at_ms"] = max(0, int(data.get("updated_at_ms") or 0))
    except (TypeError, ValueError):
        data["updated_at_ms"] = 0

    return data


def extract_referenced_assets(config_data: dict[str, Any]) -> set[str]:
    """Extrai o conjunto de assets portáteis (`series_covers/...`, `face_refs/...`) referenciados."""
    assets: set[str] = set()
    if not isinstance(config_data, dict):
        return assets

    for series in config_data.get("series") or []:
        if isinstance(series, dict):
            p = normalize_portable_path(series.get("cover_path"))
            if _is_portable_asset(p):
                assets.add(p)

    for ref in config_data.get("face_refs") or []:
        p = normalize_portable_path(ref)
        if _is_portable_asset(p):
            assets.add(p)

    for expr in config_data.get("face_expressions") or []:
        if isinstance(expr, dict):
            p = normalize_portable_path(expr.get("path"))
            if _is_portable_asset(p):
                assets.add(p)

    return assets


def is_config_effectively_empty(config_data: dict[str, Any] | None) -> bool:
    """Retorna True se o config não possui séries, referências de rosto nem chave do Gemini."""
    if not config_data or not isinstance(config_data, dict):
        return True
    settings = config_data.get("settings") if isinstance(config_data.get("settings"), dict) else {}
    api_key = str(settings.get("gemini_api_key") or "").strip()
    return (
        not (config_data.get("series") or [])
        and not (config_data.get("face_refs") or [])
        and not (config_data.get("face_expressions") or [])
        and not api_key
    )


def file_md5(path: Path) -> str:
    """Calcula o MD5 hexadecimal de um arquivo local."""
    hasher = hashlib.md5()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def bytes_md5(data: bytes) -> str:
    return hashlib.md5(data).hexdigest()


def atomic_write_bytes(dest: Path, data: bytes) -> None:
    """Grava bytes de forma atômica via arquivo temporário no mesmo diretório."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest.with_name(f".{dest.name}.{uuid.uuid4().hex}.tmp")
    try:
        tmp_path.write_bytes(data)
        os.replace(tmp_path, dest)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise


def merge_configs(
    local_cfg: dict[str, Any],
    remote_cfg: dict[str, Any],
    now_ms: int | None = None,
) -> dict[str, Any]:
    """Mescla duas versões divergentes de config.json sem perder séries, fotos ou API key."""
    local_norm = normalize_config_dict(local_cfg)
    remote_norm = normalize_config_dict(remote_cfg)

    local_ts = int(local_norm.get("updated_at_ms") or 0)
    remote_ts = int(remote_norm.get("updated_at_ms") or 0)

    if local_ts >= remote_ts:
        newer, older = local_norm, remote_norm
    else:
        newer, older = remote_norm, local_norm

    merged_settings = deepcopy(older.get("settings") or {})
    merged_settings.update(deepcopy(newer.get("settings") or {}))
    if not str(merged_settings.get("gemini_api_key") or "").strip():
        fallback_key = str((older.get("settings") or {}).get("gemini_api_key") or "").strip()
        if fallback_key:
            merged_settings["gemini_api_key"] = fallback_key

    # Séries: união por id (versão mais recente vence em conflito de mesmo id)
    series_map: dict[str, dict[str, Any]] = {}
    series_order: list[str] = []
    for source in (older.get("series") or [], newer.get("series") or []):
        for item in source:
            if not isinstance(item, dict):
                continue
            raw_id = str(item.get("id") or "").strip()
            key = f"id:{raw_id}" if raw_id else f"name:{str(item.get('game_name') or '').strip().casefold()}"
            if key not in series_map:
                series_order.append(key)
            series_map[key] = deepcopy(item)
    merged_series = [series_map[k] for k in series_order]

    # Referências de rosto: união ordenada sem duplicatas
    merged_face_refs: list[str] = []
    seen_refs: set[str] = set()
    for source in (newer.get("face_refs") or [], older.get("face_refs") or []):
        for ref in source:
            norm_ref = normalize_portable_path(ref)
            if norm_ref and norm_ref not in seen_refs:
                seen_refs.add(norm_ref)
                merged_face_refs.append(norm_ref)

    # Expressões: união por id (versão mais recente vence em conflito de mesmo id)
    expr_map: dict[str, dict[str, Any]] = {}
    expr_order: list[str] = []
    for source in (older.get("face_expressions") or [], newer.get("face_expressions") or []):
        for item in source:
            if not isinstance(item, dict):
                continue
            raw_id = str(item.get("id") or "").strip()
            key = f"id:{raw_id}" if raw_id else f"label:{str(item.get('label') or '').strip().casefold()}"
            if key not in expr_map:
                expr_order.append(key)
            expr_map[key] = deepcopy(item)
    merged_expressions = [expr_map[k] for k in expr_order]

    ts_now = _now_epoch_ms() if now_ms is None else int(now_ms)
    return normalize_config_dict(
        {
            "settings": merged_settings,
            "series": merged_series,
            "face_refs": merged_face_refs,
            "face_expressions": merged_expressions,
            "updated_at_ms": max(local_ts, remote_ts, ts_now),
        }
    )


def _build_drive_service(creds: Any):
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def _parse_http_error(err: HttpError) -> tuple[int, str, str]:
    status = int(getattr(getattr(err, "resp", None), "status", 0) or 0)
    raw = ""
    try:
        content = getattr(err, "content", b"")
        raw = content.decode("utf-8", errors="ignore") if isinstance(content, (bytes, bytearray)) else str(content)
    except Exception:
        raw = str(err)

    reason = ""
    try:
        payload = json.loads(raw)
        errors = (payload.get("error") or {}).get("errors") or []
        if errors and isinstance(errors[0], dict):
            reason = str(errors[0].get("reason") or "")
        if not reason:
            reason = str((payload.get("error") or {}).get("status") or "")
    except Exception:
        pass
    return status, reason, raw


def _translate_drive_http_error(err: HttpError) -> tuple[str, bool]:
    """Retorna `(mensagem_ptbr, drive_token_expired)` para um HttpError do Drive."""
    status, reason, raw = _parse_http_error(err)
    lower_raw = raw.lower()
    lower_reason = reason.lower()

    if (
        lower_reason in ("accessnotconfigured", "service_disabled")
        or "has not been used" in lower_raw
        or "accessnotconfigured" in lower_raw
        or "service_disabled" in lower_raw
    ):
        return (
            "A Google Drive API não está ativada no seu projeto do Google Cloud Console. "
            "Ative-a em APIs e Serviços → Biblioteca e tente novamente.",
            False,
        )

    if status == 401 or "insufficientpermissions" in lower_reason or "insufficientpermissions" in lower_raw:
        return (
            "Sessão do Google Drive expirada ou sem permissão. Clique em Conectar Google Drive.",
            True,
        )

    if status == 403 and ("quota" in lower_raw or "storage" in lower_raw):
        return (
            "Sem espaço ou cota disponível no Google Drive para salvar os dados do app.",
            False,
        )

    return (
        f"Falha ao acessar a pasta oculta do Google Drive (HTTP {status or '?'}): {reason or err}",
        False,
    )


def check_drive_access(creds: Any) -> dict[str, Any]:
    """Valida acesso à pasta oculta appDataFolder do Google Drive e obtém o e-mail da conta."""
    drive_email = ""
    drive_display_name = ""

    try:
        drive = _build_drive_service(creds)
        about = drive.about().get(fields="user(emailAddress,displayName,photoLink)").execute()
        user = about.get("user") if isinstance(about, dict) else {}
        if isinstance(user, dict):
            drive_email = str(user.get("emailAddress") or "").strip()
            drive_display_name = str(user.get("displayName") or "").strip()

        drive.files().list(
            spaces="appDataFolder",
            pageSize=1,
            fields="files(id)",
        ).execute()

        return {
            "drive_connected": True,
            "drive_email": drive_email,
            "drive_display_name": drive_display_name,
        }
    except HttpError as err:
        msg, token_expired = _translate_drive_http_error(err)
        result: dict[str, Any] = {
            "drive_connected": False,
            "drive_email": drive_email,
            "drive_display_name": drive_display_name,
            "drive_error": msg,
        }
        if token_expired:
            result["drive_token_expired"] = True
        return result
    except (auth_exceptions.TransportError, OSError, TimeoutError, httplib2.HttpLib2Error):
        return {
            "drive_connected": False,
            "offline": True,
            "drive_error": (
                "Sem conexão com a internet. O app continua funcionando normalmente com os dados locais."
            ),
        }
    except Exception as exc:
        return {
            "drive_connected": False,
            "drive_error": f"Falha ao validar Google Drive: {exc}",
        }


def get_drive_status(client_secret_path: Path, drive_token_path: Path) -> dict[str, Any]:
    """Valida a sessão independente do Google Drive (pasta oculta appDataFolder)."""
    from ai_worker.youtube_upload import load_credentials_detailed

    if not client_secret_path.is_file() or not drive_token_path.is_file():
        return {"drive_connected": False}

    creds, cred_meta = load_credentials_detailed(drive_token_path)
    if not creds:
        result: dict[str, Any] = {"drive_connected": False}
        if cred_meta.get("token_expired"):
            result["drive_token_expired"] = True
        if cred_meta.get("offline"):
            result["offline"] = True
        if cred_meta.get("error"):
            result["drive_error"] = cred_meta["error"]
        return result

    if not has_drive_appdata_scope(creds):
        return {
            "drive_connected": False,
            "drive_token_expired": True,
            "drive_error": (
                "Token do Google Drive sem permissão drive.appdata. Clique em Conectar Google Drive."
            ),
        }

    return check_drive_access(creds)


def connect_drive_account(client_secret_path: Path, drive_token_path: Path) -> dict[str, Any]:
    """Abre fluxo OAuth 2.0 exclusivo do Google Drive (`drive.appdata`)."""
    from ai_worker.youtube_upload import validate_client_secret_file

    validate_client_secret_file(client_secret_path)

    flow = InstalledAppFlow.from_client_secrets_file(str(client_secret_path), DRIVE_SCOPES)
    creds = flow.run_local_server(
        port=0,
        prompt="select_account consent",
        access_type="offline",
        open_browser=True,
        success_message=(
            "Google Drive conectado ao Creator Console! Voce ja pode fechar esta aba."
        ),
    )

    drive_token_path.parent.mkdir(parents=True, exist_ok=True)
    drive_token_path.write_text(creds.to_json(), encoding="utf-8")

    return get_drive_status(client_secret_path, drive_token_path)


def disconnect_drive_account(drive_token_path: Path) -> dict[str, Any]:
    """Revoga e remove apenas o token OAuth do Google Drive, mantendo o YouTube conectado."""
    from ai_worker.youtube_upload import revoke_google_token_file

    revoke_google_token_file(drive_token_path)
    if drive_token_path.exists():
        drive_token_path.unlink(missing_ok=True)
    return {"drive_connected": False}


def _list_appdata_files(drive: Any) -> dict[str, dict[str, Any]]:
    """Lista arquivos em appDataFolder mantendo apenas a cópia mais recente por nome."""
    files_by_name: dict[str, dict[str, Any]] = {}
    duplicate_ids: list[str] = []
    page_token: str | None = None

    while True:
        res = (
            drive.files()
            .list(
                spaces="appDataFolder",
                pageSize=1000,
                pageToken=page_token,
                fields="nextPageToken, files(id, name, md5Checksum, size, modifiedTime)",
            )
            .execute()
        )
        for item in res.get("files") or []:
            name = str(item.get("name") or "").strip()
            file_id = str(item.get("id") or "").strip()
            if not name or not file_id:
                continue
            existing = files_by_name.get(name)
            if existing is None:
                files_by_name[name] = item
            else:
                cur_mod = str(item.get("modifiedTime") or "")
                prev_mod = str(existing.get("modifiedTime") or "")
                if cur_mod > prev_mod:
                    duplicate_ids.append(str(existing["id"]))
                    files_by_name[name] = item
                else:
                    duplicate_ids.append(file_id)

        page_token = res.get("nextPageToken")
        if not page_token:
            break

    for dup_id in duplicate_ids:
        try:
            drive.files().delete(fileId=dup_id).execute()
        except Exception:
            pass

    return files_by_name


def _download_file_bytes(drive: Any, file_id: str) -> bytes:
    request = drive.files().get_media(fileId=file_id)
    buf = io.BytesIO()
    downloader = MediaIoBaseDownload(buf, request)
    done = False
    while not done:
        _, done = downloader.next_chunk()
    return buf.getvalue()


def _guess_mime_type(filename: str) -> str:
    if filename.endswith(".json"):
        return "application/json"
    guessed, _ = mimetypes.guess_type(filename)
    return guessed or "application/octet-stream"


def _upload_file_bytes(
    drive: Any,
    name: str,
    data: bytes,
    mime_type: str,
    existing_id: str | None = None,
) -> dict[str, Any]:
    media = MediaInMemoryUpload(data, mimetype=mime_type, resumable=False)
    if existing_id:
        return (
            drive.files()
            .update(
                fileId=existing_id,
                media_body=media,
                fields="id, name, md5Checksum, size, modifiedTime",
            )
            .execute()
        )
    return (
        drive.files()
        .create(
            body={"name": name, "parents": ["appDataFolder"]},
            media_body=media,
            fields="id, name, md5Checksum, size, modifiedTime",
        )
        .execute()
    )


def _delete_file(drive: Any, file_id: str) -> None:
    drive.files().delete(fileId=file_id).execute()


def _load_local_config(app_data_dir: Path) -> tuple[dict[str, Any] | None, bool]:
    path = app_data_dir / CONFIG_REMOTE_NAME
    if not path.is_file():
        return None, False
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        return None, False
    return normalize_config_dict(raw), True


def _write_local_config(app_data_dir: Path, config_data: dict[str, Any]) -> bytes:
    normalized = normalize_config_dict(config_data)
    payload = json.dumps(normalized, ensure_ascii=False, indent=2).encode("utf-8")
    atomic_write_bytes(app_data_dir / CONFIG_REMOTE_NAME, payload)
    return payload


def _load_sync_state(app_data_dir: Path) -> dict[str, Any]:
    path = app_data_dir / SYNC_STATE_FILENAME
    if not path.is_file():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def _save_sync_state(app_data_dir: Path, state: dict[str, Any]) -> None:
    payload = json.dumps(state, ensure_ascii=False, indent=2).encode("utf-8")
    atomic_write_bytes(app_data_dir / SYNC_STATE_FILENAME, payload)


def _clean_local_orphan_assets(app_data_dir: Path, referenced_assets: set[str]) -> int:
    removed = 0
    for directory in ASSET_DIRS:
        folder = app_data_dir / directory
        if not folder.is_dir():
            continue
        for entry in folder.iterdir():
            if not entry.is_file():
                continue
            if entry.name.startswith(".") or entry.name.endswith(".tmp"):
                continue
            rel = f"{directory}/{entry.name}"
            if rel not in referenced_assets:
                entry.unlink(missing_ok=True)
                removed += 1
    return removed


def _clean_remote_orphan_assets(
    drive: Any,
    remote_files: dict[str, dict[str, Any]],
    referenced_assets: set[str],
) -> int:
    removed = 0
    for remote_name, meta in list(remote_files.items()):
        rel = remote_to_portable_name(remote_name)
        if rel is None:
            continue
        if rel not in referenced_assets:
            _delete_file(drive, str(meta["id"]))
            remote_files.pop(remote_name, None)
            removed += 1
    return removed


def _pull_referenced_assets(
    drive: Any,
    app_data_dir: Path,
    remote_files: dict[str, dict[str, Any]],
    referenced_assets: set[str],
) -> int:
    downloaded = 0
    for rel in sorted(referenced_assets):
        remote_name = portable_to_remote_name(rel)
        if not remote_name:
            continue
        meta = remote_files.get(remote_name)
        if not meta:
            continue
        dest = app_data_dir / Path(*rel.split("/"))
        remote_md5 = str(meta.get("md5Checksum") or "").lower()
        if dest.is_file() and remote_md5 and file_md5(dest).lower() == remote_md5:
            continue
        if dest.is_file() and not remote_md5:
            continue
        data = _download_file_bytes(drive, str(meta["id"]))
        atomic_write_bytes(dest, data)
        downloaded += 1
    return downloaded


def _push_referenced_assets(
    drive: Any,
    app_data_dir: Path,
    remote_files: dict[str, dict[str, Any]],
    referenced_assets: set[str],
) -> int:
    uploaded = 0
    for rel in sorted(referenced_assets):
        remote_name = portable_to_remote_name(rel)
        if not remote_name:
            continue
        src = app_data_dir / Path(*rel.split("/"))
        if not src.is_file():
            continue
        data = src.read_bytes()
        local_md5 = bytes_md5(data).lower()
        existing = remote_files.get(remote_name)
        existing_md5 = str(existing.get("md5Checksum") or "").lower() if existing else ""
        if existing and existing_md5 == local_md5:
            continue
        meta = _upload_file_bytes(
            drive,
            name=remote_name,
            data=data,
            mime_type=_guess_mime_type(src.name),
            existing_id=str(existing["id"]) if existing else None,
        )
        remote_files[remote_name] = meta
        uploaded += 1
    return uploaded


def sync_app_data(
    client_secret_path: Path,
    token_path: Path,
    app_data_dir: Path,
    mode: str = "auto",
) -> dict[str, Any]:
    """Sincroniza config.json (incluindo gemini_api_key) e assets na pasta oculta do Drive."""
    from ai_worker.youtube_upload import load_credentials_detailed

    if mode not in ("auto", "push", "pull"):
        raise ValueError(f"Modo de sincronização inválido: {mode}")

    if not client_secret_path.is_file():
        raise RuntimeError("Importe o client_secret.json nas Configurações > Conta Google.")

    creds, cred_meta = load_credentials_detailed(token_path)
    if not creds:
        raise RuntimeError(
            cred_meta.get("error")
            or "Conecte o Google Drive nas Configurações > Conta Google."
        )

    if not has_drive_appdata_scope(creds):
        raise RuntimeError(
            "Conecte o Google Drive nas Configurações > Conta Google para autorizar o backup na nuvem."
        )

    app_data_dir.mkdir(parents=True, exist_ok=True)
    local_cfg, local_exists = _load_local_config(app_data_dir)
    sync_state = _load_sync_state(app_data_dir)
    last_synced_ts = int(sync_state.get("last_synced_updated_at_ms") or 0)

    drive_email = ""

    try:
        drive = _build_drive_service(creds)
        about = drive.about().get(fields="user(emailAddress,displayName)").execute()
        user = about.get("user") if isinstance(about, dict) else {}
        if isinstance(user, dict):
            drive_email = str(user.get("emailAddress") or "").strip()

        remote_files = _list_appdata_files(drive)
        remote_config_meta = remote_files.get(CONFIG_REMOTE_NAME)
        remote_cfg: dict[str, Any] | None = None
        if remote_config_meta:
            remote_bytes = _download_file_bytes(drive, str(remote_config_meta["id"]))
            parsed_remote = json.loads(remote_bytes.decode("utf-8"))
            if isinstance(parsed_remote, dict):
                remote_cfg = normalize_config_dict(parsed_remote)
    except HttpError as err:
        msg, _ = _translate_drive_http_error(err)
        raise RuntimeError(msg) from err
    except (auth_exceptions.TransportError, OSError, TimeoutError, httplib2.HttpLib2Error) as err:
        raise RuntimeError(
            "Sem conexão com a internet. O app continua funcionando normalmente com os dados locais."
        ) from err

    now_ms = _now_epoch_ms()
    local_ts = int((local_cfg or {}).get("updated_at_ms") or 0)
    remote_ts = int((remote_cfg or {}).get("updated_at_ms") or 0)
    local_empty = is_config_effectively_empty(local_cfg)
    remote_empty = is_config_effectively_empty(remote_cfg)

    def finalize_state(synced_updated_at_ms: int, config_md5_hex: str) -> dict[str, Any]:
        new_state = {
            "last_synced_at_ms": _now_epoch_ms(),
            "last_synced_updated_at_ms": int(synced_updated_at_ms),
            "drive_email": drive_email,
            "config_md5": config_md5_hex,
        }
        _save_sync_state(app_data_dir, new_state)
        return new_state

    def do_push(target_cfg: dict[str, Any]) -> tuple[int, int, str]:
        normalized = normalize_config_dict(target_cfg)
        original_ts = int(normalized.get("updated_at_ms") or 0)
        if original_ts == 0:
            normalized["updated_at_ms"] = now_ms
            _write_local_config(app_data_dir, normalized)
        referenced = extract_referenced_assets(normalized)
        # Ordem segura: envia assets antes de atualizar config.json
        uploaded = _push_referenced_assets(drive, app_data_dir, remote_files, referenced)
        config_bytes = json.dumps(normalized, ensure_ascii=False, indent=2).encode("utf-8")
        config_md5_hex = bytes_md5(config_bytes)
        existing_id = str(remote_config_meta["id"]) if remote_config_meta else None
        existing_md5 = str(remote_config_meta.get("md5Checksum") or "").lower() if remote_config_meta else ""
        if not existing_id or existing_md5 != config_md5_hex.lower():
            _upload_file_bytes(
                drive,
                name=CONFIG_REMOTE_NAME,
                data=config_bytes,
                mime_type="application/json",
                existing_id=existing_id,
            )
        removed_remote = _clean_remote_orphan_assets(drive, remote_files, referenced)
        finalize_state(int(normalized.get("updated_at_ms") or 0), config_md5_hex)
        return uploaded, removed_remote, config_md5_hex

    def do_pull(target_cfg: dict[str, Any]) -> tuple[int, int, str]:
        normalized = normalize_config_dict(target_cfg)
        referenced = extract_referenced_assets(normalized)
        downloaded = _pull_referenced_assets(drive, app_data_dir, remote_files, referenced)
        config_bytes = _write_local_config(app_data_dir, normalized)
        config_md5_hex = bytes_md5(config_bytes)
        removed_local = _clean_local_orphan_assets(app_data_dir, referenced)
        finalize_state(int(normalized.get("updated_at_ms") or 0), config_md5_hex)
        return downloaded, removed_local, config_md5_hex

    def do_merge() -> dict[str, Any]:
        merged = merge_configs(local_cfg or {}, remote_cfg or {}, now_ms=now_ms)
        referenced = extract_referenced_assets(merged)
        # Baixa assets remotos que ainda não existem localmente antes de gravar config mesclado
        downloaded = _pull_referenced_assets(drive, app_data_dir, remote_files, referenced)
        config_bytes = _write_local_config(app_data_dir, merged)
        # Envia assets locais novos e o config.json mesclado por último
        uploaded = _push_referenced_assets(drive, app_data_dir, remote_files, referenced)
        config_md5_hex = bytes_md5(config_bytes)
        existing_id = str(remote_config_meta["id"]) if remote_config_meta else None
        _upload_file_bytes(
            drive,
            name=CONFIG_REMOTE_NAME,
            data=config_bytes,
            mime_type="application/json",
            existing_id=existing_id,
        )
        removed_local = _clean_local_orphan_assets(app_data_dir, referenced)
        removed_remote = _clean_remote_orphan_assets(drive, remote_files, referenced)
        state = finalize_state(int(merged.get("updated_at_ms") or 0), config_md5_hex)
        return {
            "action": "merged",
            "uploaded_assets": uploaded,
            "downloaded_assets": downloaded,
            "removed_local_assets": removed_local,
            "removed_remote_assets": removed_remote,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    # --- Decisão de ação conforme modo ---
    if mode == "pull":
        if remote_cfg is None:
            return {
                "action": "up_to_date",
                "uploaded_assets": 0,
                "downloaded_assets": 0,
                "removed_local_assets": 0,
                "removed_remote_assets": 0,
                "drive_email": drive_email,
                "last_synced_at_ms": int(sync_state.get("last_synced_at_ms") or now_ms),
                "last_synced_updated_at_ms": last_synced_ts,
            }
        downloaded, removed_local, _ = do_pull(remote_cfg)
        state = _load_sync_state(app_data_dir)
        return {
            "action": "pulled",
            "uploaded_assets": 0,
            "downloaded_assets": downloaded,
            "removed_local_assets": removed_local,
            "removed_remote_assets": 0,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    if mode == "push":
        if remote_cfg is not None and not remote_empty:
            remote_advanced = remote_ts > last_synced_ts
            differs = remote_cfg != (local_cfg or {})
            if remote_advanced and differs and not local_empty:
                return do_merge()
        if local_cfg is None:
            return {
                "action": "up_to_date",
                "uploaded_assets": 0,
                "downloaded_assets": 0,
                "removed_local_assets": 0,
                "removed_remote_assets": 0,
                "drive_email": drive_email,
                "last_synced_at_ms": int(sync_state.get("last_synced_at_ms") or now_ms),
                "last_synced_updated_at_ms": last_synced_ts,
            }
        uploaded, removed_remote, _ = do_push(local_cfg)
        state = _load_sync_state(app_data_dir)
        return {
            "action": "pushed",
            "uploaded_assets": uploaded,
            "downloaded_assets": 0,
            "removed_local_assets": 0,
            "removed_remote_assets": removed_remote,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    # mode == "auto"
    if remote_cfg is None:
        if not local_exists or (local_empty and local_ts == 0):
            return {
                "action": "up_to_date",
                "uploaded_assets": 0,
                "downloaded_assets": 0,
                "removed_local_assets": 0,
                "removed_remote_assets": 0,
                "drive_email": drive_email,
                "last_synced_at_ms": int(sync_state.get("last_synced_at_ms") or now_ms),
                "last_synced_updated_at_ms": last_synced_ts,
            }
        uploaded, removed_remote, _ = do_push(local_cfg or {})
        state = _load_sync_state(app_data_dir)
        return {
            "action": "pushed",
            "uploaded_assets": uploaded,
            "downloaded_assets": 0,
            "removed_local_assets": 0,
            "removed_remote_assets": removed_remote,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    if local_empty and not remote_empty:
        downloaded, removed_local, _ = do_pull(remote_cfg)
        state = _load_sync_state(app_data_dir)
        return {
            "action": "pulled",
            "uploaded_assets": 0,
            "downloaded_assets": downloaded,
            "removed_local_assets": removed_local,
            "removed_remote_assets": 0,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    if local_cfg is not None and local_ts == remote_ts:
        referenced = extract_referenced_assets(remote_cfg)
        downloaded = _pull_referenced_assets(drive, app_data_dir, remote_files, referenced)
        uploaded = _push_referenced_assets(drive, app_data_dir, remote_files, referenced)
        config_bytes = json.dumps(local_cfg, ensure_ascii=False, indent=2).encode("utf-8")
        state = finalize_state(remote_ts, bytes_md5(config_bytes))
        action = "up_to_date" if (downloaded == 0 and uploaded == 0) else (
            "pulled" if downloaded > 0 and uploaded == 0 else (
                "pushed" if uploaded > 0 and downloaded == 0 else "merged"
            )
        )
        return {
            "action": action,
            "uploaded_assets": uploaded,
            "downloaded_assets": downloaded,
            "removed_local_assets": 0,
            "removed_remote_assets": 0,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    local_changed = local_ts > last_synced_ts
    remote_changed = remote_ts > last_synced_ts

    # Primeiro sync em ambos os PCs já com dados -> merge não-destrutivo
    if last_synced_ts == 0 and not local_empty and not remote_empty:
        if local_cfg == remote_cfg:
            referenced = extract_referenced_assets(remote_cfg)
            downloaded = _pull_referenced_assets(drive, app_data_dir, remote_files, referenced)
            uploaded = _push_referenced_assets(drive, app_data_dir, remote_files, referenced)
            config_bytes = json.dumps(remote_cfg, ensure_ascii=False, indent=2).encode("utf-8")
            state = finalize_state(max(local_ts, remote_ts), bytes_md5(config_bytes))
            return {
                "action": "up_to_date" if (downloaded == 0 and uploaded == 0) else "merged",
                "uploaded_assets": uploaded,
                "downloaded_assets": downloaded,
                "removed_local_assets": 0,
                "removed_remote_assets": 0,
                "drive_email": drive_email,
                "last_synced_at_ms": state["last_synced_at_ms"],
                "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
            }
        return do_merge()

    if local_changed and remote_changed and local_cfg != remote_cfg:
        return do_merge()

    if remote_ts > local_ts and not local_changed:
        downloaded, removed_local, _ = do_pull(remote_cfg)
        state = _load_sync_state(app_data_dir)
        return {
            "action": "pulled",
            "uploaded_assets": 0,
            "downloaded_assets": downloaded,
            "removed_local_assets": removed_local,
            "removed_remote_assets": 0,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    if local_ts > remote_ts and not remote_changed:
        uploaded, removed_remote, _ = do_push(local_cfg or {})
        state = _load_sync_state(app_data_dir)
        return {
            "action": "pushed",
            "uploaded_assets": uploaded,
            "downloaded_assets": 0,
            "removed_local_assets": 0,
            "removed_remote_assets": removed_remote,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    # Caso residual (ex: timestamps fora de ordem ou config igual com metadados distintos)
    if remote_ts >= local_ts:
        downloaded, removed_local, _ = do_pull(remote_cfg)
        state = _load_sync_state(app_data_dir)
        return {
            "action": "pulled",
            "uploaded_assets": 0,
            "downloaded_assets": downloaded,
            "removed_local_assets": removed_local,
            "removed_remote_assets": 0,
            "drive_email": drive_email,
            "last_synced_at_ms": state["last_synced_at_ms"],
            "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
        }

    uploaded, removed_remote, _ = do_push(local_cfg or {})
    state = _load_sync_state(app_data_dir)
    return {
        "action": "pushed",
        "uploaded_assets": uploaded,
        "downloaded_assets": 0,
        "removed_local_assets": 0,
        "removed_remote_assets": removed_remote,
        "drive_email": drive_email,
        "last_synced_at_ms": state["last_synced_at_ms"],
        "last_synced_updated_at_ms": state["last_synced_updated_at_ms"],
    }
