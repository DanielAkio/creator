"""Ponto de entrada CLI / NDJSON do AI Worker chamado pelo backend Rust (Tauri)."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from ai_worker.drive_sync import (
    connect_drive_account,
    disconnect_drive_account,
    sync_app_data,
)
from ai_worker.gemini_seo import (
    generate_series_info,
    generate_youtube_seo,
    test_gemini_connection,
)
from ai_worker.gemini_thumb import generate_thumbnail
from ai_worker.transcribe import run_transcription
from ai_worker.youtube_upload import (
    connect_youtube_account,
    create_youtube_playlist,
    disconnect_youtube_account,
    estimate_next_episode,
    get_youtube_status,
    list_youtube_playlists,
    upload_youtube_video,
)


def emit_json(payload: dict) -> None:
    """Escreve uma linha NDJSON em UTF-8 no stdout com flush imediato."""
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(prog="ai-worker")
    sub = parser.add_subparsers(dest="command", required=True)

    # Subcomando: transcribe
    p_tr = sub.add_parser("transcribe")
    p_tr.add_argument("--wav", required=True)
    p_tr.add_argument("--vad", default="true")
    p_tr.add_argument("--prompt", default="")

    # Subcomando: seo
    p_seo = sub.add_parser("seo")
    p_seo.add_argument("--request-json", required=True)

    # Subcomando: test-gemini
    p_test = sub.add_parser("test-gemini")
    p_test.add_argument("--model", default="gemini-4-hydrogen")

    # Subcomando: thumbnail
    p_thumb = sub.add_parser("thumbnail")
    p_thumb.add_argument("--request-json", required=True)

    # Subcomando: series-info
    p_series = sub.add_parser("series-info")
    p_series.add_argument("--request-json", required=True)

    # Subcomandos: youtube-*
    for cmd_name in (
        "youtube-status",
        "youtube-connect",
        "youtube-disconnect",
        "youtube-playlists",
    ):
        p_yt = sub.add_parser(cmd_name)
        p_yt.add_argument("--client-secret", required=True)
        p_yt.add_argument("--token", required=True)
        if cmd_name in ("youtube-status", "youtube-connect", "youtube-disconnect"):
            p_yt.add_argument("--drive-token", required=False)

    # Subcomandos: drive-connect / drive-disconnect
    for cmd_name in ("drive-connect", "drive-disconnect"):
        p_drv = sub.add_parser(cmd_name)
        p_drv.add_argument("--client-secret", required=True)
        p_drv.add_argument("--token", required=True)
        p_drv.add_argument("--youtube-token", required=False)

    p_yt_pl = sub.add_parser("youtube-create-playlist")
    p_yt_pl.add_argument("--client-secret", required=True)
    p_yt_pl.add_argument("--token", required=True)
    p_yt_pl.add_argument("--request-json", required=True)

    p_yt_ep = sub.add_parser("youtube-estimate-episode")
    p_yt_ep.add_argument("--client-secret", required=True)
    p_yt_ep.add_argument("--token", required=True)
    p_yt_ep.add_argument("--request-json", required=True)

    p_yt_up = sub.add_parser("youtube-upload")
    p_yt_up.add_argument("--client-secret", required=True)
    p_yt_up.add_argument("--token", required=True)
    p_yt_up.add_argument("--request-json", required=True)

    # Subcomando: drive-sync
    p_drive = sub.add_parser("drive-sync")
    p_drive.add_argument("--client-secret", required=True)
    p_drive.add_argument("--token", required=True)
    p_drive.add_argument("--app-data-dir", required=True)
    p_drive.add_argument("--mode", choices=("auto", "push", "pull"), default="auto")

    args = parser.parse_args()

    try:
        if args.command == "transcribe":
            vad_enabled = str(args.vad).lower() in ("1", "true", "yes", "on")
            result = run_transcription(
                wav_path=args.wav,
                vad_filter=vad_enabled,
                initial_prompt=args.prompt or None,
                emit=emit_json,
            )
            emit_json({"type": "done", "data": result})

        elif args.command == "seo":
            api_key = os.environ.get("GEMINI_API_KEY", "")
            req = json.loads(Path(args.request_json).read_text(encoding="utf-8"))
            result = generate_youtube_seo(
                api_key=api_key,
                model=req.get("model", "gemini-4-hydrogen"),
                transcript_text=req.get("transcript_text", ""),
                game_name=req.get("game_name", ""),
                episode_number=int(req.get("episode_number", 1)),
                title_pattern=req.get("title_pattern", "{jogo} #{episodio} - {titulo}"),
                game_summary=req.get("game_summary", ""),
                series_hashtags=req.get("series_hashtags", ""),
                extra_instructions=req.get("extra_instructions"),
                custom_prompt_title=req.get("custom_prompt_title"),
                custom_prompt_description=req.get("custom_prompt_description"),
                custom_prompt_moments=req.get("custom_prompt_moments"),
            )
            emit_json({"type": "done", "data": result})

        elif args.command == "test-gemini":
            api_key = os.environ.get("GEMINI_API_KEY", "")
            result = test_gemini_connection(api_key=api_key, model=args.model)
            emit_json({"type": "done", "data": result})

        elif args.command == "thumbnail":
            api_key = os.environ.get("GEMINI_API_KEY", "")
            req = json.loads(Path(args.request_json).read_text(encoding="utf-8"))
            result = generate_thumbnail(
                api_key=api_key,
                model=req.get("model", "gemini-nano-banana-3"),
                output_path=req["output_path"],
                game_name=req.get("game_name", "Gameplay"),
                episode_number=int(req.get("episode_number", 1)),
                thumb_text=req.get("thumb_text", ""),
                expression=req.get("expression", "surpreso"),
                face_ref_paths=req.get("face_ref_paths") or [],
                game_frame_path=req.get("game_frame_path"),
                extra_style=req.get("extra_style"),
                custom_prompt=req.get("custom_prompt"),
            )
            emit_json({"type": "done", "data": result})

        elif args.command == "series-info":
            api_key = os.environ.get("GEMINI_API_KEY", "")
            req = json.loads(Path(args.request_json).read_text(encoding="utf-8"))
            result = generate_series_info(
                api_key=api_key,
                model=req.get("model", "gemini-4-hydrogen"),
                game_name=req.get("game_name", ""),
                custom_prompt=req.get("custom_prompt"),
            )
            emit_json({"type": "done", "data": result})

        elif args.command == "youtube-status":
            drive_token = Path(args.drive_token) if args.drive_token else None
            result = get_youtube_status(Path(args.client_secret), Path(args.token), drive_token)
            emit_json({"type": "done", "data": result})

        elif args.command == "youtube-connect":
            drive_token = Path(args.drive_token) if args.drive_token else None
            result = connect_youtube_account(Path(args.client_secret), Path(args.token), drive_token)
            emit_json({"type": "done", "data": result})

        elif args.command == "youtube-disconnect":
            drive_token = Path(args.drive_token) if args.drive_token else None
            result = disconnect_youtube_account(
                Path(args.client_secret), Path(args.token), drive_token
            )
            emit_json({"type": "done", "data": result})

        elif args.command == "drive-connect":
            secret = Path(args.client_secret)
            drive_token = Path(args.token)
            drive_status = connect_drive_account(secret, drive_token)
            if args.youtube_token:
                result = get_youtube_status(secret, Path(args.youtube_token), drive_token)
            else:
                result = drive_status
            emit_json({"type": "done", "data": result})

        elif args.command == "drive-disconnect":
            secret = Path(args.client_secret)
            drive_token = Path(args.token)
            drive_status = disconnect_drive_account(drive_token)
            if args.youtube_token:
                result = get_youtube_status(secret, Path(args.youtube_token), drive_token)
            else:
                result = drive_status
            emit_json({"type": "done", "data": result})

        elif args.command == "youtube-playlists":
            result = list_youtube_playlists(Path(args.client_secret), Path(args.token))
            emit_json({"type": "done", "data": result})

        elif args.command == "youtube-create-playlist":
            req = json.loads(Path(args.request_json).read_text(encoding="utf-8"))
            result = create_youtube_playlist(
                Path(args.client_secret),
                Path(args.token),
                title=str(req.get("title") or ""),
                description=str(req.get("description") or ""),
                privacy_status=str(req.get("privacy_status") or "public"),
            )
            emit_json({"type": "done", "data": result})

        elif args.command == "youtube-estimate-episode":
            req = json.loads(Path(args.request_json).read_text(encoding="utf-8"))
            result = estimate_next_episode(
                Path(args.client_secret),
                Path(args.token),
                game_name=str(req.get("game_name") or ""),
                playlist_id=req.get("playlist_id"),
                title_pattern=str(req.get("title_pattern") or ""),
            )
            emit_json({"type": "done", "data": result})

        elif args.command == "youtube-upload":
            req = json.loads(Path(args.request_json).read_text(encoding="utf-8"))
            result = upload_youtube_video(
                Path(args.client_secret),
                Path(args.token),
                req,
                emit=emit_json,
            )
            emit_json({"type": "done", "data": result})

        elif args.command == "drive-sync":
            result = sync_app_data(
                Path(args.client_secret),
                Path(args.token),
                Path(args.app_data_dir),
                mode=args.mode,
            )
            emit_json({"type": "done", "data": result})

    except Exception as exc:
        emit_json({"type": "error", "message": str(exc)})
        sys.exit(1)


if __name__ == "__main__":
    main()
