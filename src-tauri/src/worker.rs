use crate::media::{
    extract_wav_for_transcription, no_window_command, system32_command, MediaFileLocks,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

pub struct WorkerState {
    pub active_pid: Arc<Mutex<Option<u32>>>,
}

impl Default for WorkerState {
    fn default() -> Self {
        Self {
            active_pid: Arc::new(Mutex::new(None)),
        }
    }
}

pub struct YoutubeUploadState {
    pub active_pid: Arc<Mutex<Option<u32>>>,
}

impl Default for YoutubeUploadState {
    fn default() -> Self {
        Self {
            active_pid: Arc::new(Mutex::new(None)),
        }
    }
}

#[derive(Clone, Default)]
pub struct DriveSyncState {
    pub lock: Arc<Mutex<()>>,
}

pub fn resolve_python_exe() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("ai_worker").join(".venv").join("Scripts").join("python.exe"));
            if let Some(p1) = dir.parent() {
                if let Some(p2) = p1.parent() {
                    if let Some(p3) = p2.parent() {
                        candidates.push(p3.join("ai_worker").join(".venv").join("Scripts").join("python.exe"));
                    }
                }
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("ai_worker").join(".venv").join("Scripts").join("python.exe"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("ai_worker").join(".venv").join("Scripts").join("python.exe"));
        }
    }

    for c in candidates {
        if c.is_file() {
            return Ok(c);
        }
    }

    Err("Python do ai_worker (.venv/Scripts/python.exe) não encontrado. Execute 'uv sync' dentro de ai_worker/.".into())
}

#[derive(Debug, Deserialize)]
pub struct TranscribeRequest {
    pub media_path: String,
    pub track_number: u32,
    pub vad_filter: bool,
    pub prompt: String,
}

pub fn run_transcription_job(
    app: AppHandle,
    state_pid: Arc<Mutex<Option<u32>>>,
    media_locks: MediaFileLocks,
    req: TranscribeRequest,
) -> Result<(), String> {
    let python = resolve_python_exe()?;

    let _ = app.emit(
        "transcribe-event",
        serde_json::json!({
            "type": "status",
            "message": format!("Extraindo faixa {} com FFmpeg...", req.track_number)
        }),
    );

    let temp_dir = std::env::temp_dir().join(format!("creator_console_tr_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("Erro ao criar temp dir: {e}"))?;
    let wav_path = temp_dir.join("audio.wav");

    let extract_res = {
        let _read_guard = media_locks.acquire_read(&req.media_path);
        extract_wav_for_transcription(&req.media_path, req.track_number, &wav_path)
    };
    if let Err(e) = extract_res {
        let _ = std::fs::remove_dir_all(&temp_dir);
        let _ = app.emit(
            "transcribe-event",
            serde_json::json!({ "type": "error", "message": e }),
        );
        return Err(e);
    }

    let _ = app.emit(
        "transcribe-event",
        serde_json::json!({
            "type": "status",
            "message": "Áudio extraído. Iniciando modelo de transcrição..."
        }),
    );

    let mut child = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .args([
            "-m",
            "ai_worker.main",
            "transcribe",
            "--wav",
            wav_path.to_str().ok_or("Caminho WAV inválido")?,
            "--vad",
            if req.vad_filter { "true" } else { "false" },
            "--prompt",
            &req.prompt,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let _ = std::fs::remove_dir_all(&temp_dir);
            format!("Falha ao iniciar Python AI Worker: {e}")
        })?;

    if let Ok(mut guard) = state_pid.lock() {
        *guard = Some(child.id());
    }

    let stderr_handle = child.stderr.take().map(|mut err_pipe| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = err_pipe.read_to_string(&mut buf);
            buf
        })
    });

    let stdout = child.stdout.take().ok_or("stdout indisponível")?;
    let reader = BufReader::new(stdout);
    let mut saw_done_or_error = false;

    for line in reader.lines().flatten() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if let Some(t) = val.get("type").and_then(|v| v.as_str()) {
                if t == "done" || t == "error" {
                    saw_done_or_error = true;
                }
            }
            let _ = app.emit("transcribe-event", val);
        }
    }

    let status = child.wait().map_err(|e| format!("Erro aguardando worker: {e}"))?;
    if let Ok(mut guard) = state_pid.lock() {
        *guard = None;
    }
    let _ = stderr_handle.and_then(|h| h.join().ok());
    let _ = std::fs::remove_dir_all(&temp_dir);

    if !status.success() && !saw_done_or_error {
        let _ = app.emit(
            "transcribe-event",
            serde_json::json!({ "type": "cancelled", "message": "Transcrição interrompida." }),
        );
    }

    Ok(())
}

pub fn cancel_active_worker(state_pid: &Arc<Mutex<Option<u32>>>) -> Result<(), String> {
    let pid_opt = state_pid.lock().map_err(|_| "Lock falhou")?.take();
    if let Some(pid) = pid_opt {
        #[cfg(target_os = "windows")]
        {
            let _ = system32_command("taskkill.exe")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output();
        }
    }
    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SeoRequest {
    pub model: String,
    pub transcript_text: String,
    pub game_name: String,
    pub episode_number: u32,
    pub title_pattern: String,
    pub game_summary: String,
    #[serde(default)]
    pub series_hashtags: String,
    pub extra_instructions: Option<String>,
    pub custom_prompt_title: Option<String>,
    pub custom_prompt_description: Option<String>,
    pub custom_prompt_moments: Option<String>,
}

pub fn run_gemini_seo(api_key: &str, req: &SeoRequest) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let temp_file = std::env::temp_dir().join(format!("creator_console_seo_{}.json", uuid::Uuid::new_v4()));
    let payload = serde_json::to_string(req).map_err(|e| format!("Erro serializando SEO req: {e}"))?;
    std::fs::write(&temp_file, payload).map_err(|e| format!("Erro escrevendo temp req: {e}"))?;

    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .env("GEMINI_API_KEY", api_key)
        .args([
            "-m",
            "ai_worker.main",
            "seo",
            "--request-json",
            temp_file.to_str().ok_or("Caminho temp inválido")?,
        ])
        .output();

    let _ = std::fs::remove_file(&temp_file);
    let output = output.map_err(|e| format!("Erro executando ai_worker seo: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

pub fn run_test_gemini(api_key: &str, model: &str) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .env("GEMINI_API_KEY", api_key)
        .args(["-m", "ai_worker.main", "test-gemini", "--model", model])
        .output()
        .map_err(|e| format!("Erro executando test-gemini: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

pub fn run_generate_series_info(
    api_key: &str,
    model: &str,
    game_name: &str,
    custom_prompt: Option<&str>,
) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let temp_file = std::env::temp_dir().join(format!("creator_console_series_{}.json", uuid::Uuid::new_v4()));
    let payload = serde_json::json!({
        "model": model,
        "game_name": game_name,
        "custom_prompt": custom_prompt,
    });
    std::fs::write(&temp_file, payload.to_string()).map_err(|e| format!("Erro escrevendo temp req: {e}"))?;

    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .env("GEMINI_API_KEY", api_key)
        .args([
            "-m",
            "ai_worker.main",
            "series-info",
            "--request-json",
            temp_file.to_str().ok_or("Caminho temp inválido")?,
        ])
        .output();

    let _ = std::fs::remove_file(&temp_file);
    let output = output.map_err(|e| format!("Erro executando series-info: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ThumbnailRequest {
    pub model: String,
    pub output_path: Option<String>,
    pub game_name: String,
    pub episode_number: u32,
    pub thumb_text: String,
    pub expression: String,
    pub face_ref_paths: Vec<String>,
    pub game_frame_path: Option<String>,
    pub extra_style: Option<String>,
    pub custom_prompt: Option<String>,
}

pub fn run_gemini_thumbnail(api_key: &str, mut req: ThumbnailRequest) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    if req.output_path.as_deref().unwrap_or("").trim().is_empty() {
        let out_dir = std::env::temp_dir().join("creator_console_thumbs");
        std::fs::create_dir_all(&out_dir).map_err(|e| format!("Erro ao criar pasta thumbs: {e}"))?;
        let out_file = out_dir.join(format!("thumb_ep{}_{}.jpg", req.episode_number, uuid::Uuid::new_v4()));
        req.output_path = Some(out_file.to_string_lossy().to_string());
    }

    let temp_file = std::env::temp_dir().join(format!("creator_console_thumb_req_{}.json", uuid::Uuid::new_v4()));
    let payload = serde_json::to_string(&req).map_err(|e| format!("Erro serializando thumb req: {e}"))?;
    std::fs::write(&temp_file, payload).map_err(|e| format!("Erro escrevendo temp req: {e}"))?;

    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .env("GEMINI_API_KEY", api_key)
        .args([
            "-m",
            "ai_worker.main",
            "thumbnail",
            "--request-json",
            temp_file.to_str().ok_or("Caminho temp inválido")?,
        ])
        .output();

    let _ = std::fs::remove_file(&temp_file);
    let output = output.map_err(|e| format!("Erro executando ai_worker thumbnail: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

fn default_playlist_privacy() -> String {
    "public".to_string()
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CreateYoutubePlaylistRequest {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_playlist_privacy")]
    pub privacy_status: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct EstimateYoutubeEpisodeRequest {
    pub game_name: String,
    pub playlist_id: Option<String>,
    #[serde(default)]
    pub title_pattern: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct YoutubeUploadRequest {
    pub video_path: String,
    pub title: String,
    pub description: String,
    pub tags: String,
    pub category_id: String,
    pub language: String,
    pub made_for_kids: bool,
    pub thumbnail_path: Option<String>,
    pub playlist_id: Option<String>,
    pub playlist_title: Option<String>,
}

fn run_youtube_simple_cmd(cmd_name: &str, client_secret: &Path, token: &Path) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .args([
            "-m",
            "ai_worker.main",
            cmd_name,
            "--client-secret",
            client_secret.to_str().ok_or("Caminho client_secret inválido")?,
            "--token",
            token.to_str().ok_or("Caminho token inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro executando {cmd_name}: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

fn run_youtube_status_cmd(
    cmd_name: &str,
    client_secret: &Path,
    token: &Path,
    drive_token: &Path,
) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .args([
            "-m",
            "ai_worker.main",
            cmd_name,
            "--client-secret",
            client_secret.to_str().ok_or("Caminho client_secret inválido")?,
            "--token",
            token.to_str().ok_or("Caminho token inválido")?,
            "--drive-token",
            drive_token.to_str().ok_or("Caminho drive_token inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro executando {cmd_name}: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

pub fn run_youtube_status(
    client_secret: &Path,
    token: &Path,
    drive_token: &Path,
) -> Result<Value, String> {
    run_youtube_status_cmd("youtube-status", client_secret, token, drive_token)
}

pub fn run_youtube_connect(
    client_secret: &Path,
    token: &Path,
    drive_token: &Path,
) -> Result<Value, String> {
    run_youtube_status_cmd("youtube-connect", client_secret, token, drive_token)
}

pub fn run_youtube_disconnect(
    client_secret: &Path,
    token: &Path,
    drive_token: &Path,
) -> Result<Value, String> {
    run_youtube_status_cmd("youtube-disconnect", client_secret, token, drive_token)
}

fn run_drive_auth_cmd(
    cmd_name: &str,
    client_secret: &Path,
    drive_token: &Path,
    youtube_token: &Path,
) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .args([
            "-m",
            "ai_worker.main",
            cmd_name,
            "--client-secret",
            client_secret.to_str().ok_or("Caminho client_secret inválido")?,
            "--token",
            drive_token.to_str().ok_or("Caminho drive_token inválido")?,
            "--youtube-token",
            youtube_token.to_str().ok_or("Caminho youtube_token inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro executando {cmd_name}: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

pub fn run_drive_connect(
    client_secret: &Path,
    drive_token: &Path,
    youtube_token: &Path,
) -> Result<Value, String> {
    run_drive_auth_cmd("drive-connect", client_secret, drive_token, youtube_token)
}

pub fn run_drive_disconnect(
    client_secret: &Path,
    drive_token: &Path,
    youtube_token: &Path,
) -> Result<Value, String> {
    run_drive_auth_cmd("drive-disconnect", client_secret, drive_token, youtube_token)
}

pub fn run_youtube_playlists(client_secret: &Path, token: &Path) -> Result<Value, String> {
    run_youtube_simple_cmd("youtube-playlists", client_secret, token)
}

pub fn run_drive_sync(
    client_secret: &Path,
    token: &Path,
    app_data_dir: &Path,
    mode: &str,
) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .args([
            "-m",
            "ai_worker.main",
            "drive-sync",
            "--client-secret",
            client_secret.to_str().ok_or("Caminho client_secret inválido")?,
            "--token",
            token.to_str().ok_or("Caminho token inválido")?,
            "--app-data-dir",
            app_data_dir.to_str().ok_or("Caminho app_data_dir inválido")?,
            "--mode",
            mode,
        ])
        .output()
        .map_err(|e| format!("Erro executando drive-sync: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

pub fn run_youtube_create_playlist(
    client_secret: &Path,
    token: &Path,
    req: &CreateYoutubePlaylistRequest,
) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let temp_file = std::env::temp_dir().join(format!(
        "creator_console_yt_playlist_{}.json",
        uuid::Uuid::new_v4()
    ));
    let payload =
        serde_json::to_string(req).map_err(|e| format!("Erro serializando playlist YouTube: {e}"))?;
    std::fs::write(&temp_file, payload)
        .map_err(|e| format!("Erro escrevendo temp playlist YouTube: {e}"))?;

    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .args([
            "-m",
            "ai_worker.main",
            "youtube-create-playlist",
            "--client-secret",
            client_secret.to_str().ok_or("Caminho client_secret inválido")?,
            "--token",
            token.to_str().ok_or("Caminho token inválido")?,
            "--request-json",
            temp_file.to_str().ok_or("Caminho temp inválido")?,
        ])
        .output();

    let _ = std::fs::remove_file(&temp_file);
    let output = output.map_err(|e| format!("Erro executando youtube-create-playlist: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

pub fn run_youtube_estimate_episode(
    client_secret: &Path,
    token: &Path,
    req: &EstimateYoutubeEpisodeRequest,
) -> Result<Value, String> {
    let python = resolve_python_exe()?;
    let temp_file = std::env::temp_dir().join(format!(
        "creator_console_yt_ep_{}.json",
        uuid::Uuid::new_v4()
    ));
    let payload = serde_json::to_string(req)
        .map_err(|e| format!("Erro serializando estimativa de episódio: {e}"))?;
    std::fs::write(&temp_file, payload)
        .map_err(|e| format!("Erro escrevendo temp estimativa de episódio: {e}"))?;

    let output = no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .args([
            "-m",
            "ai_worker.main",
            "youtube-estimate-episode",
            "--client-secret",
            client_secret.to_str().ok_or("Caminho client_secret inválido")?,
            "--token",
            token.to_str().ok_or("Caminho token inválido")?,
            "--request-json",
            temp_file.to_str().ok_or("Caminho temp inválido")?,
        ])
        .output();

    let _ = std::fs::remove_file(&temp_file);
    let output = output.map_err(|e| format!("Erro executando youtube-estimate-episode: {e}"))?;

    parse_worker_single_result(&output.stdout, &output.stderr)
}

pub fn run_youtube_upload_job(
    app: AppHandle,
    state_pid: Arc<Mutex<Option<u32>>>,
    client_secret: PathBuf,
    token: PathBuf,
    req: YoutubeUploadRequest,
) -> Result<(), String> {
    let python = match resolve_python_exe() {
        Ok(p) => p,
        Err(e) => {
            let _ = app.emit(
                "youtube-upload-event",
                serde_json::json!({ "type": "error", "message": e }),
            );
            return Err(e);
        }
    };

    let temp_file = std::env::temp_dir().join(format!(
        "creator_console_yt_upload_{}.json",
        uuid::Uuid::new_v4()
    ));
    let payload = serde_json::to_string(&req).map_err(|e| {
        let msg = format!("Erro serializando upload YouTube: {e}");
        let _ = app.emit(
            "youtube-upload-event",
            serde_json::json!({ "type": "error", "message": msg }),
        );
        msg
    })?;
    if let Err(e) = std::fs::write(&temp_file, payload) {
        let msg = format!("Erro gravando temp upload YouTube: {e}");
        let _ = app.emit(
            "youtube-upload-event",
            serde_json::json!({ "type": "error", "message": msg }),
        );
        return Err(msg);
    }

    let mut child = match no_window_command(python.to_str().ok_or("Caminho Python inválido")?)
        .args([
            "-m",
            "ai_worker.main",
            "youtube-upload",
            "--client-secret",
            client_secret.to_str().ok_or("Caminho client_secret inválido")?,
            "--token",
            token.to_str().ok_or("Caminho token inválido")?,
            "--request-json",
            temp_file.to_str().ok_or("Caminho temp inválido")?,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            let _ = std::fs::remove_file(&temp_file);
            let msg = format!("Falha ao iniciar upload do YouTube: {e}");
            let _ = app.emit(
                "youtube-upload-event",
                serde_json::json!({ "type": "error", "message": msg }),
            );
            return Err(msg);
        }
    };

    if let Ok(mut guard) = state_pid.lock() {
        *guard = Some(child.id());
    }

    let stdout = child.stdout.take().ok_or("stdout indisponível")?;
    let reader = BufReader::new(stdout);
    let mut saw_done_or_error = false;

    for line in reader.lines().flatten() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if let Some(t) = val.get("type").and_then(|v| v.as_str()) {
                if t == "done" || t == "error" {
                    saw_done_or_error = true;
                }
            }
            let _ = app.emit("youtube-upload-event", val);
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Erro aguardando upload YouTube: {e}"))?;
    if let Ok(mut guard) = state_pid.lock() {
        *guard = None;
    }
    let _ = std::fs::remove_file(&temp_file);

    if !status.success() && !saw_done_or_error {
        let _ = app.emit(
            "youtube-upload-event",
            serde_json::json!({ "type": "cancelled", "message": "Upload cancelado." }),
        );
    }

    Ok(())
}

pub fn cancel_youtube_upload(state_pid: &Arc<Mutex<Option<u32>>>) -> Result<(), String> {
    cancel_active_worker(state_pid)
}

fn parse_worker_single_result(stdout: &[u8], stderr: &[u8]) -> Result<Value, String> {
    let out_str = String::from_utf8_lossy(stdout);
    for line in out_str.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            match val.get("type").and_then(|v| v.as_str()) {
                Some("done") => {
                    return Ok(val.get("data").cloned().unwrap_or(Value::Null));
                }
                Some("error") => {
                    let msg = val
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Erro desconhecido no AI Worker");
                    return Err(msg.to_string());
                }
                _ => {}
            }
        }
    }

    let err_str = String::from_utf8_lossy(stderr);
    Err(format!(
        "Resposta inesperada do AI Worker: {}",
        err_str.trim()
    ))
}
