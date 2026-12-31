"""Integração oficial com YouTube Data API v3 (OAuth 2.0 Desktop + Upload Resumable)."""

from __future__ import annotations

import json
import re
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlencode
from urllib.request import Request as UrlRequest, urlopen

import httplib2
from google.auth import exceptions as auth_exceptions
from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload

YOUTUBE_SCOPES = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube",
]
# Mantém apenas escopos do YouTube neste fluxo para evitar `servicerestricted`
# ao selecionar um Canal de Marca (Brand Account), que não possui Google Drive.
SCOPES = list(YOUTUBE_SCOPES)

CHUNK_SIZE_BYTES = 8 * 1024 * 1024  # 8 MB
MAX_RETRIES = 5
MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024  # 2 MB (limite oficial YouTube)
RETRIABLE_STATUS_CODES = {500, 502, 503, 504}
VALID_PLAYLIST_PRIVACY = {"public", "unlisted", "private"}


def _fmt_bytes(num_bytes: float) -> str:
    gb = 1024.0 * 1024.0 * 1024.0
    mb = 1024.0 * 1024.0
    kb = 1024.0
    if num_bytes >= gb:
        return f"{num_bytes / gb:.2f} GB"
    if num_bytes >= mb:
        return f"{num_bytes / mb:.1f} MB"
    if num_bytes >= kb:
        return f"{num_bytes / kb:.0f} KB"
    return f"{int(num_bytes)} B"


def _fmt_eta(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    h = total // 3600
    m = (total % 3600) // 60
    s = total % 60
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def validate_client_secret_file(path: Path) -> None:
    """Valida se o JSON baixado do Google Cloud possui credenciais OAuth válidas."""
    if not path.is_file():
        raise ValueError(f"Arquivo client_secret.json não encontrado: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(f"Arquivo client_secret.json inválido: {exc}") from exc

    if not isinstance(data, dict):
        raise ValueError("Arquivo client_secret.json inválido (esperado objeto JSON).")

    section = data.get("installed") or data.get("web")
    if not isinstance(section, dict):
        raise ValueError(
            "Arquivo client_secret.json inválido (esperada seção 'installed' ou 'web')."
        )

    client_id = str(section.get("client_id") or "").strip()
    client_secret = str(section.get("client_secret") or "").strip()
    if not client_id or not client_secret:
        raise ValueError(
            "Arquivo client_secret.json incompleto (client_id ou client_secret ausente)."
        )


def sanitize_youtube_tags(raw_tags: str | list[str] | None) -> list[str]:
    """Limpa, deduplica e limita tags ao teto conservador de 500 caracteres do YouTube."""
    if not raw_tags:
        return []

    if isinstance(raw_tags, str):
        candidates = raw_tags.split(",")
    else:
        candidates = list(raw_tags)

    cleaned: list[str] = []
    seen: set[str] = set()
    used_chars = 0

    for item in candidates:
        tag = str(item).replace("<", "").replace(">", "").strip()
        tag = " ".join(tag.split())
        if not tag:
            continue
        key = tag.casefold()
        if key in seen:
            continue

        # YouTube conta vírgula entre tags e aspas extras quando a tag contém espaço
        extra_cost = (1 if cleaned else 0) + len(tag) + (2 if " " in tag else 0)
        if used_chars + extra_cost > 500:
            break

        seen.add(key)
        cleaned.append(tag)
        used_chars += extra_cost

    return cleaned


def build_video_body(
    title: str,
    description: str,
    tags: str | list[str] | None,
    category_id: str = "20",
    language: str = "pt-BR",
    made_for_kids: bool = False,
) -> dict[str, Any]:
    """Monta o payload de `videos.insert` sempre forçando privacidade `private`."""
    clean_title = (title or "").replace("<", "").replace(">", "").strip()
    if not clean_title:
        raise ValueError("O título do vídeo não pode ficar vazio.")
    clean_title = clean_title[:100].strip()

    clean_desc = (description or "").replace("<", "").replace(">", "")[:5000]
    clean_tags = sanitize_youtube_tags(tags)
    clean_lang = (language or "pt-BR").strip() or "pt-BR"
    clean_category = str(category_id or "20").strip() or "20"

    snippet: dict[str, Any] = {
        "title": clean_title,
        "description": clean_desc,
        "categoryId": clean_category,
        "defaultLanguage": clean_lang,
        "defaultAudioLanguage": clean_lang,
    }
    if clean_tags:
        snippet["tags"] = clean_tags

    return {
        "snippet": snippet,
        "status": {
            "privacyStatus": "private",
            "selfDeclaredMadeForKids": bool(made_for_kids),
        },
    }


def load_credentials_detailed(token_path: Path) -> tuple[Credentials | None, dict[str, Any]]:
    """Carrega e renova o token OAuth salvo preservando os escopos reais concedidos."""
    if not token_path.is_file():
        return None, {}
    try:
        # Não passar SCOPES aqui para preservar os escopos realmente salvos no token
        creds = Credentials.from_authorized_user_file(str(token_path))
    except Exception as exc:
        return None, {
            "token_expired": True,
            "error": f"Token Google salvo inválido ou corrompido: {exc}",
        }

    if creds.valid:
        return creds, {}

    if creds.expired and creds.refresh_token:
        try:
            creds.refresh(Request())
            token_path.parent.mkdir(parents=True, exist_ok=True)
            token_path.write_text(creds.to_json(), encoding="utf-8")
            return creds, {}
        except auth_exceptions.RefreshError:
            return None, {
                "token_expired": True,
                "error": (
                    "Sua sessão Google expirou (projetos no modo 'Testando' expiram a cada 7 dias). "
                    "Clique em Conectar Conta Google para renovar."
                ),
            }
        except (auth_exceptions.TransportError, OSError, TimeoutError, httplib2.HttpLib2Error):
            return None, {
                "offline": True,
                "error": (
                    "Sem conexão com a internet. O app continua funcionando normalmente com os dados locais."
                ),
            }
        except Exception as exc:
            return None, {"error": f"Falha ao renovar sessão Google: {exc}"}

    return None, {
        "token_expired": True,
        "error": "Sua sessão Google expirou. Clique em Conectar Conta Google para renovar.",
    }


def load_credentials(token_path: Path) -> Credentials | None:
    """Carrega e renova o token OAuth salvo localmente, se válido."""
    creds, _ = load_credentials_detailed(token_path)
    return creds


def _build_youtube_service(creds: Credentials):
    return build("youtube", "v3", credentials=creds, cache_discovery=False)


def get_youtube_status(
    client_secret_path: Path,
    token_path: Path,
    drive_token_path: Path | None = None,
) -> dict[str, Any]:
    """Verifica credenciais e valida independentemente as sessões do YouTube e do Google Drive."""
    has_client_secret = client_secret_path.is_file()
    if not has_client_secret:
        return {
            "has_client_secret": False,
            "connected": False,
            "drive_connected": False,
        }

    status: dict[str, Any] = {
        "has_client_secret": True,
        "connected": False,
        "drive_connected": False,
    }

    creds, cred_meta = load_credentials_detailed(token_path)
    if not creds:
        status.update(cred_meta)
    else:
        try:
            youtube = _build_youtube_service(creds)
            res = youtube.channels().list(part="snippet", mine=True).execute()
            items = res.get("items") or []
            if not items:
                status["error"] = "Nenhum canal do YouTube foi encontrado nesta conta Google."
            else:
                ch = items[0]
                snippet = ch.get("snippet") or {}
                thumbs = snippet.get("thumbnails") or {}
                thumb_url = (
                    (thumbs.get("default") or {}).get("url")
                    or (thumbs.get("medium") or {}).get("url")
                    or ""
                )
                status.update(
                    {
                        "connected": True,
                        "channel_id": ch.get("id", ""),
                        "channel_title": snippet.get("title", ""),
                        "channel_handle": snippet.get("customUrl", ""),
                        "channel_thumbnail": thumb_url,
                    }
                )
        except (auth_exceptions.TransportError, OSError, TimeoutError, httplib2.HttpLib2Error):
            status["offline"] = True
            status["error"] = (
                "Sem conexão com a internet. O app continua funcionando normalmente com os dados locais."
            )
        except Exception as exc:
            status["error"] = f"Falha ao validar sessão do YouTube: {exc}"

    if drive_token_path is not None:
        from ai_worker.drive_sync import get_drive_status

        drive_info = get_drive_status(client_secret_path, drive_token_path)
        for key, value in drive_info.items():
            if key == "offline" and status.get("offline"):
                continue
            status[key] = value

    return status


def connect_youtube_account(
    client_secret_path: Path,
    token_path: Path,
    drive_token_path: Path | None = None,
) -> dict[str, Any]:
    """Abre o fluxo OAuth 2.0 exclusivo do YouTube (compatível com Canal de Marca)."""
    validate_client_secret_file(client_secret_path)

    flow = InstalledAppFlow.from_client_secrets_file(str(client_secret_path), SCOPES)
    creds = flow.run_local_server(
        port=0,
        prompt="select_account consent",
        access_type="offline",
        open_browser=True,
        success_message=(
            "Canal do YouTube conectado ao Creator Console! Voce ja pode fechar esta aba."
        ),
    )

    token_path.parent.mkdir(parents=True, exist_ok=True)
    token_path.write_text(creds.to_json(), encoding="utf-8")

    return get_youtube_status(client_secret_path, token_path, drive_token_path)


def revoke_google_token_file(token_path: Path, timeout: float = 5.0) -> bool:
    """Revoga o refresh_token (ou access_token) no endpoint oficial do Google antes de apagar localmente."""
    if not token_path.is_file():
        return False
    try:
        payload = json.loads(token_path.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            return False
        token_value = str(payload.get("refresh_token") or payload.get("token") or "").strip()
        if not token_value:
            return False
        body = urlencode({"token": token_value}).encode("utf-8")
        req = UrlRequest(
            "https://oauth2.googleapis.com/revoke",
            data=body,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        with urlopen(req, timeout=timeout) as resp:
            status = getattr(resp, "status", 200)
            return 200 <= int(status) < 300
    except Exception:
        return False


def disconnect_youtube_account(
    client_secret_path: Path,
    token_path: Path,
    drive_token_path: Path | None = None,
) -> dict[str, Any]:
    """Revoga e remove apenas o token OAuth do YouTube, mantendo o Google Drive conectado."""
    revoke_google_token_file(token_path)
    if token_path.exists():
        token_path.unlink(missing_ok=True)
    return get_youtube_status(client_secret_path, token_path, drive_token_path)


def build_playlist_body(
    title: str,
    description: str = "",
    privacy_status: str = "public",
) -> dict[str, Any]:
    """Monta o payload de `playlists.insert` com validação de título e privacidade."""
    clean_title = (title or "").replace("<", "").replace(">", "").strip()
    if not clean_title:
        raise ValueError("O título da playlist não pode ficar vazio.")
    clean_title = clean_title[:150].strip()

    clean_desc = (description or "").replace("<", "").replace(">", "")[:5000]
    clean_privacy = (privacy_status or "public").strip().lower()
    if clean_privacy not in VALID_PLAYLIST_PRIVACY:
        raise ValueError(
            f"Privacidade de playlist inválida: '{privacy_status}'. Use public, unlisted ou private."
        )

    return {
        "snippet": {
            "title": clean_title,
            "description": clean_desc,
            "defaultLanguage": "pt-BR",
        },
        "status": {
            "privacyStatus": clean_privacy,
        },
    }


def create_youtube_playlist(
    client_secret_path: Path,
    token_path: Path,
    title: str,
    description: str = "",
    privacy_status: str = "public",
) -> dict[str, Any]:
    """Cria uma nova playlist no canal conectado do YouTube."""
    if not client_secret_path.is_file():
        raise RuntimeError("Importe o client_secret.json nas Configurações > YouTube.")

    creds = load_credentials(token_path)
    if not creds:
        raise RuntimeError("Conecte sua conta do YouTube nas Configurações > YouTube.")

    body = build_playlist_body(
        title=title,
        description=description,
        privacy_status=privacy_status,
    )
    youtube = _build_youtube_service(creds)
    res = youtube.playlists().insert(part="snippet,status", body=body).execute()

    playlist_id = str(res.get("id") or "").strip()
    if not playlist_id:
        raise RuntimeError("Playlist criada, mas o YouTube não retornou o ID da playlist.")

    snippet = res.get("snippet") or {}
    return {
        "id": playlist_id,
        "title": str(snippet.get("title") or body["snippet"]["title"]),
        "item_count": 0,
        "thumbnail_url": "",
    }


def _normalize_match_text(text: str) -> str:
    """Remove acentos, pontuação e normaliza espaços para comparação flexível."""
    nfd = unicodedata.normalize("NFD", text or "")
    no_marks = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    cleaned = re.sub(r"[^a-zA-Z0-9]+", " ", no_marks.lower())
    return " ".join(cleaned.split())


def extract_episode_number(
    title: str,
    game_name: str = "",
    title_pattern: str = "",
) -> int | None:
    """Extrai o número do episódio de um título evitando falsos positivos (ex: Cyberpunk 2077)."""
    raw_title = (title or "").strip()
    if not raw_title:
        return None

    pattern = (title_pattern or "").strip()
    if "{episodio}" in pattern:
        parts = re.split(r"(\{jogo\}|\{episodio\}|\{titulo\})", pattern)
        regex_parts: list[str] = []
        for part in parts:
            if part == "{jogo}":
                clean_game = (game_name or "").strip()
                regex_parts.append(re.escape(clean_game) if clean_game else r".+?")
            elif part == "{episodio}":
                regex_parts.append(r"(?P<ep>\d{1,4})")
            elif part == "{titulo}":
                regex_parts.append(r".*")
            else:
                regex_parts.append(re.escape(part))
        match = re.search("".join(regex_parts), raw_title, flags=re.IGNORECASE)
        if match:
            ep = int(match.group("ep"))
            if ep >= 1:
                return ep

    hash_match = re.search(r"#(\d{1,4})\b", raw_title)
    if hash_match:
        ep = int(hash_match.group(1))
        if ep >= 1:
            return ep

    word_match = re.search(
        r"\b(?:ep\.?|epis[oó]dio|parte|pt\.?)\s*#?\s*(\d{1,4})\b",
        raw_title,
        flags=re.IGNORECASE,
    )
    if word_match:
        ep = int(word_match.group(1))
        if ep >= 1:
            return ep

    return None


def _fetch_playlist_titles(
    youtube: Any,
    playlist_id: str,
    max_pages: int = 4,
) -> list[str]:
    """Lê os títulos de uma playlist (1 quota unit por página) ignorando vídeos indisponíveis."""
    titles: list[str] = []
    page_token: str | None = None
    skip_titles = {"deleted video", "private video"}

    for _ in range(max_pages):
        res = (
            youtube.playlistItems()
            .list(
                part="snippet",
                playlistId=playlist_id,
                maxResults=50,
                pageToken=page_token,
            )
            .execute()
        )
        for item in res.get("items") or []:
            snippet = item.get("snippet") or {}
            title = str(snippet.get("title") or "").strip()
            if not title or title.lower() in skip_titles:
                continue
            titles.append(title)
        page_token = res.get("nextPageToken")
        if not page_token:
            break

    return titles


def estimate_next_episode(
    client_secret_path: Path,
    token_path: Path,
    game_name: str,
    playlist_id: str | None = None,
    title_pattern: str = "",
) -> dict[str, Any]:
    """Estima o próximo número de episódio via playlist vinculada ou uploads recentes do canal."""
    if not client_secret_path.is_file():
        raise RuntimeError("Importe o client_secret.json nas Configurações > YouTube.")

    creds = load_credentials(token_path)
    if not creds:
        raise RuntimeError("Conecte sua conta do YouTube nas Configurações > YouTube.")

    youtube = _build_youtube_service(creds)
    clean_playlist_id = (playlist_id or "").strip()

    if clean_playlist_id:
        source = "playlist"
        candidate_titles = _fetch_playlist_titles(youtube, clean_playlist_id, max_pages=4)
    else:
        source = "channel_uploads"
        ch_res = youtube.channels().list(part="contentDetails", mine=True).execute()
        ch_items = ch_res.get("items") or []
        uploads_id = ""
        if ch_items:
            uploads_id = str(
                ((ch_items[0].get("contentDetails") or {}).get("relatedPlaylists") or {}).get(
                    "uploads"
                )
                or ""
            ).strip()

        raw_titles = (
            _fetch_playlist_titles(youtube, uploads_id, max_pages=3) if uploads_id else []
        )
        normalized_game = _normalize_match_text(game_name)
        candidate_titles = (
            [t for t in raw_titles if normalized_game in _normalize_match_text(t)]
            if normalized_game
            else []
        )

    max_ep: int | None = None
    last_video_title: str | None = None
    for title in candidate_titles:
        ep = extract_episode_number(title, game_name=game_name, title_pattern=title_pattern)
        if ep is not None and (max_ep is None or ep > max_ep):
            max_ep = ep
            last_video_title = title

    if max_ep is not None:
        next_episode = max_ep + 1
        last_episode: int | None = max_ep
    elif candidate_titles:
        next_episode = len(candidate_titles) + 1
        last_episode = None
        last_video_title = candidate_titles[-1]
    else:
        next_episode = 1
        last_episode = None
        last_video_title = None

    return {
        "next_episode": next_episode,
        "last_episode": last_episode,
        "last_video_title": last_video_title,
        "source": source,
        "matched_videos": len(candidate_titles),
    }


def list_youtube_playlists(client_secret_path: Path, token_path: Path) -> list[dict[str, Any]]:
    """Lista até 200 playlists da conta conectada no YouTube."""
    if not client_secret_path.is_file():
        raise RuntimeError("Importe o client_secret.json nas Configurações > YouTube.")

    creds = load_credentials(token_path)
    if not creds:
        raise RuntimeError("Conecte sua conta do YouTube nas Configurações > YouTube.")

    youtube = _build_youtube_service(creds)
    playlists: list[dict[str, Any]] = []
    page_token: str | None = None

    for _ in range(4):
        res = (
            youtube.playlists()
            .list(
                part="snippet,contentDetails",
                mine=True,
                maxResults=50,
                pageToken=page_token,
            )
            .execute()
        )
        for item in res.get("items") or []:
            snippet = item.get("snippet") or {}
            content_details = item.get("contentDetails") or {}
            thumbs = snippet.get("thumbnails") or {}
            thumb_url = (
                (thumbs.get("medium") or {}).get("url")
                or (thumbs.get("default") or {}).get("url")
                or ""
            )
            playlists.append(
                {
                    "id": item.get("id", ""),
                    "title": snippet.get("title", ""),
                    "item_count": int(content_details.get("itemCount") or 0),
                    "thumbnail_url": thumb_url,
                }
            )
        page_token = res.get("nextPageToken")
        if not page_token:
            break

    return playlists


def upload_youtube_video(
    client_secret_path: Path,
    token_path: Path,
    req: dict[str, Any],
    emit: Callable[[dict[str, Any]], None],
) -> dict[str, Any]:
    """Envia vídeo original (.mkv) via resumable upload como Privado, thumbnail e playlist."""
    if not client_secret_path.is_file():
        raise RuntimeError("Importe o client_secret.json nas Configurações > YouTube.")

    creds = load_credentials(token_path)
    if not creds:
        raise RuntimeError("Conecte sua conta do YouTube nas Configurações > YouTube.")

    video_path = Path(str(req.get("video_path") or ""))
    if not video_path.is_file():
        raise RuntimeError(f"Arquivo de vídeo não encontrado: {video_path}")

    total_bytes = video_path.stat().st_size
    if total_bytes <= 0:
        raise RuntimeError("O arquivo de vídeo está vazio.")

    body = build_video_body(
        title=str(req.get("title") or ""),
        description=str(req.get("description") or ""),
        tags=req.get("tags"),
        category_id=str(req.get("category_id") or "20"),
        language=str(req.get("language") or "pt-BR"),
        made_for_kids=bool(req.get("made_for_kids", False)),
    )

    emit(
        {
            "type": "status",
            "stage": "preparing",
            "ratio": 0.01,
            "message": "Iniciando upload para o YouTube...",
        }
    )

    youtube = _build_youtube_service(creds)
    media = MediaFileUpload(
        str(video_path),
        mimetype="application/octet-stream",
        chunksize=CHUNK_SIZE_BYTES,
        resumable=True,
    )
    request = youtube.videos().insert(
        part="snippet,status",
        body=body,
        media_body=media,
    )

    response: dict[str, Any] | None = None
    retry = 0
    started_at = time.monotonic()

    while response is None:
        try:
            status, response = request.next_chunk()
            retry = 0
            if status:
                video_ratio = min(1.0, max(0.0, float(status.progress())))
                uploaded_bytes = int(status.resumable_progress)
                elapsed = max(0.001, time.monotonic() - started_at)
                speed_bps = uploaded_bytes / elapsed
                eta_seconds: float | None = None
                if speed_bps > 0 and uploaded_bytes < total_bytes:
                    eta_seconds = (total_bytes - uploaded_bytes) / speed_bps
                pct = int(round(video_ratio * 100))
                speed_str = f"{_fmt_bytes(speed_bps)}/s"
                eta_str = f" · Falta ~{_fmt_eta(eta_seconds)}" if eta_seconds is not None else ""
                emit(
                    {
                        "type": "progress",
                        "stage": "uploading_video",
                        "ratio": round(video_ratio * 0.95, 4),
                        "uploaded_bytes": uploaded_bytes,
                        "total_bytes": total_bytes,
                        "speed_bps": speed_bps,
                        "eta_seconds": eta_seconds,
                        "message": (
                            f"Enviando vídeo ({pct}%) · "
                            f"{_fmt_bytes(uploaded_bytes)} / {_fmt_bytes(total_bytes)} · "
                            f"{speed_str}{eta_str}"
                        ),
                    }
                )
        except HttpError as err:
            if err.resp is not None and err.resp.status in RETRIABLE_STATUS_CODES:
                retry += 1
                if retry > MAX_RETRIES:
                    raise RuntimeError(f"Erro temporário do YouTube após {MAX_RETRIES} tentativas: {err}") from err
                wait_s = 2 ** retry
                emit(
                    {
                        "type": "status",
                        "stage": "retrying",
                        "message": f"Falha temporária (HTTP {err.resp.status}). Tentando novamente em {wait_s}s ({retry}/{MAX_RETRIES})...",
                    }
                )
                time.sleep(wait_s)
            else:
                raise RuntimeError(f"YouTube recusou o upload: {err}") from err
        except (OSError, TimeoutError, httplib2.HttpLib2Error) as err:
            retry += 1
            if retry > MAX_RETRIES:
                raise RuntimeError(f"Falha de rede após {MAX_RETRIES} tentativas: {err}") from err
            wait_s = 2 ** retry
            emit(
                {
                    "type": "status",
                    "stage": "retrying",
                    "message": f"Oscilação de rede. Tentando novamente em {wait_s}s ({retry}/{MAX_RETRIES})...",
                }
            )
            time.sleep(wait_s)

    video_id = str(response.get("id") or "").strip()
    if not video_id:
        raise RuntimeError("Upload finalizado, mas o YouTube não retornou o ID do vídeo.")

    thumbnail_uploaded = False
    thumbnail_warning: str | None = None
    thumb_raw = str(req.get("thumbnail_path") or "").strip()
    if thumb_raw:
        thumb_path = Path(thumb_raw)
        if thumb_path.is_file():
            emit(
                {
                    "type": "status",
                    "stage": "uploading_thumbnail",
                    "ratio": 0.96,
                    "message": "Enviando thumbnail...",
                }
            )
            try:
                thumb_size = thumb_path.stat().st_size
                if thumb_size > MAX_THUMBNAIL_BYTES:
                    thumbnail_warning = (
                        f"Thumbnail não enviada: arquivo tem {_fmt_bytes(thumb_size)} "
                        "(limite do YouTube é 2 MB)."
                    )
                else:
                    thumb_media = MediaFileUpload(str(thumb_path))
                    youtube.thumbnails().set(videoId=video_id, media_body=thumb_media).execute()
                    thumbnail_uploaded = True
            except Exception as exc:
                thumbnail_warning = f"Vídeo enviado, mas houve falha ao enviar a thumbnail: {exc}"
        else:
            thumbnail_warning = f"Thumbnail não encontrada: {thumb_path}"

    playlist_added = False
    playlist_warning: str | None = None
    playlist_id = str(req.get("playlist_id") or "").strip()
    playlist_title = str(req.get("playlist_title") or "").strip() or None
    if playlist_id:
        emit(
            {
                "type": "status",
                "stage": "adding_playlist",
                "ratio": 0.98,
                "message": "Adicionando vídeo à playlist...",
            }
        )
        try:
            youtube.playlistItems().insert(
                part="snippet",
                body={
                    "snippet": {
                        "playlistId": playlist_id,
                        "resourceId": {
                            "kind": "youtube#video",
                            "videoId": video_id,
                        },
                    }
                },
            ).execute()
            playlist_added = True
        except Exception as exc:
            playlist_warning = f"Vídeo enviado, mas houve falha ao adicionar à playlist: {exc}"

    return {
        "video_id": video_id,
        "watch_url": f"https://youtu.be/{video_id}",
        "studio_url": f"https://studio.youtube.com/video/{video_id}/edit",
        "title": body["snippet"]["title"],
        "privacy_status": "private",
        "uploaded_at": datetime.now(timezone.utc).isoformat(),
        "thumbnail_uploaded": thumbnail_uploaded,
        "thumbnail_warning": thumbnail_warning,
        "playlist_added": playlist_added,
        "playlist_id": playlist_id or None,
        "playlist_title": playlist_title,
        "playlist_warning": playlist_warning,
    }
