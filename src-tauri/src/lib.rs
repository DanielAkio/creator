mod audio_master;
mod config;
mod media;
mod worker;

use audio_master::{
    prepare_master_preview, run_audio_master, AudioMasterRequest, AudioMasterResult,
    AudioMasterState, AudioPreset, AudioPreviewPair,
};

use config::{
    app_data_dir, drive_token_path, ensure_portable_config_on_disk, face_refs_dir, load_app_data,
    remove_unused_cover_file, save_app_data, series_covers_dir, sync_state_path,
    youtube_client_secret_path, youtube_token_path, AppData, AppSettings, FaceExpression,
    SeriesProfile,
};
use media::{
    delete_thumbnail_file, episode_thumbnail_dir, extract_video_frame, import_reference_image,
    no_window_command, prepare_audio_preview_clip, probe_media, scan_episode_files,
    EpisodeFilesScan, MediaInfo,
};
use serde_json::Value;
use std::fs;
use std::path::Path;
use tauri::{AppHandle, State};
use worker::{
    cancel_active_worker, cancel_youtube_upload, run_drive_connect, run_drive_disconnect,
    run_drive_sync, run_gemini_seo, run_gemini_thumbnail, run_generate_series_info,
    run_test_gemini, run_transcription_job, run_youtube_connect, run_youtube_create_playlist,
    run_youtube_disconnect, run_youtube_estimate_episode, run_youtube_playlists,
    run_youtube_status, run_youtube_upload_job, CreateYoutubePlaylistRequest, DriveSyncState,
    EstimateYoutubeEpisodeRequest, SeoRequest, ThumbnailRequest, TranscribeRequest, WorkerState,
    YoutubeUploadRequest, YoutubeUploadState,
};

#[tauri::command]
fn get_app_data() -> Result<AppData, String> {
    load_app_data()
}

#[tauri::command]
fn save_settings(settings: AppSettings) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    data.settings = settings;
    save_app_data(&mut data)?;
    Ok(data)
}

#[tauri::command]
fn upsert_series(profile: SeriesProfile) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    let mut old_cover_to_check: Option<String> = None;
    if let Some(existing) = data.series.iter_mut().find(|s| s.id == profile.id) {
        if existing.cover_path != profile.cover_path && !existing.cover_path.trim().is_empty() {
            old_cover_to_check = Some(existing.cover_path.clone());
        }
        *existing = profile;
    } else {
        let mut p = profile;
        if p.id.trim().is_empty() {
            p.id = uuid::Uuid::new_v4().to_string();
        }
        data.series.push(p);
    }
    save_app_data(&mut data)?;
    if let Some(old_cover) = old_cover_to_check {
        remove_unused_cover_file(&old_cover, &data.series);
    }
    Ok(data)
}

#[tauri::command]
fn delete_series(id: String) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    let removed_covers: Vec<String> = data
        .series
        .iter()
        .filter(|s| s.id == id && !s.cover_path.trim().is_empty())
        .map(|s| s.cover_path.clone())
        .collect();
    data.series.retain(|s| s.id != id);
    save_app_data(&mut data)?;
    for old_cover in removed_covers {
        remove_unused_cover_file(&old_cover, &data.series);
    }
    Ok(data)
}

fn detect_image_ext_from_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("png");
    }
    if bytes.len() >= 3 && bytes[0..3] == [0xFF, 0xD8, 0xFF] {
        return Some("jpg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some("gif");
    }
    None
}

fn save_series_cover_from_source(source_path: &str) -> Result<String, String> {
    let trimmed = source_path.trim();
    if trimmed.is_empty() {
        return Err("Informe um arquivo ou URL de imagem.".to_string());
    }

    let covers_dir = series_covers_dir()?;

    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let tmp_path = covers_dir.join(format!("tmp_{}.bin", uuid::Uuid::new_v4()));
        let out = no_window_command("curl.exe")
            .args([
                "-fsSL",
                "--max-time",
                "25",
                "-A",
                "Mozilla/5.0",
                "-o",
                tmp_path.to_str().ok_or("Caminho temporário inválido")?,
                trimmed,
            ])
            .output()
            .map_err(|e| format!("Erro ao baixar imagem: {e}"))?;

        if !out.status.success() || !tmp_path.is_file() {
            let _ = fs::remove_file(&tmp_path);
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(format!("Falha ao baixar imagem da URL: {}", err.trim()));
        }

        let head = fs::read(&tmp_path).map_err(|e| format!("Erro ao ler imagem baixada: {e}"))?;
        let Some(ext) = detect_image_ext_from_bytes(&head) else {
            let _ = fs::remove_file(&tmp_path);
            return Err("A URL informada não retornou uma imagem válida (PNG, JPG, WEBP ou GIF).".to_string());
        };

        let dest = covers_dir.join(format!("cover_{}.{}", uuid::Uuid::new_v4(), ext));
        fs::rename(&tmp_path, &dest).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("Erro ao salvar capa baixada: {e}")
        })?;
        return Ok(dest.to_string_lossy().to_string());
    }

    let src = Path::new(trimmed);
    if !src.is_file() {
        return Err(format!("Imagem não encontrada: {trimmed}"));
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("jpg")
        .to_lowercase();
    let dest = covers_dir.join(format!("cover_{}.{}", uuid::Uuid::new_v4(), ext));
    fs::copy(src, &dest).map_err(|e| format!("Erro ao copiar capa da série: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
async fn save_series_cover_cmd(source_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_series_cover_from_source(&source_path))
        .await
        .map_err(|e| format!("Erro interno salvando capa: {e}"))?
}

#[tauri::command]
fn add_face_ref_cmd(source_path: String) -> Result<AppData, String> {
    let src = Path::new(&source_path);
    if !src.is_file() {
        return Err(format!("Imagem não encontrada: {source_path}"));
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("jpg")
        .to_lowercase();
    let dest_dir = face_refs_dir()?;
    let dest = dest_dir.join(format!("face_{}.{}", uuid::Uuid::new_v4(), ext));
    fs::copy(src, &dest).map_err(|e| format!("Erro ao copiar foto de referência: {e}"))?;

    let mut data = load_app_data()?;
    data.face_refs.push(dest.to_string_lossy().to_string());
    save_app_data(&mut data)?;
    Ok(data)
}

#[tauri::command]
fn remove_face_ref_cmd(path: String) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    data.face_refs.retain(|p| p != &path);
    let _ = fs::remove_file(&path);
    save_app_data(&mut data)?;
    Ok(data)
}

#[tauri::command]
fn add_face_expression_cmd(label: String, source_path: String) -> Result<AppData, String> {
    let src = Path::new(&source_path);
    if !src.is_file() {
        return Err(format!("Imagem não encontrada: {source_path}"));
    }
    let clean_label = label.trim();
    if clean_label.is_empty() {
        return Err("Informe o nome da expressão (ex: Chocado, Rindo, Tenso).".into());
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("jpg")
        .to_lowercase();
    let dest_dir = face_refs_dir()?;
    let id = uuid::Uuid::new_v4().to_string();
    let dest = dest_dir.join(format!("expr_{id}.{ext}"));
    fs::copy(src, &dest).map_err(|e| format!("Erro ao copiar foto da expressão: {e}"))?;

    let mut data = load_app_data()?;
    data.face_expressions.push(FaceExpression {
        id,
        label: clean_label.to_string(),
        path: dest.to_string_lossy().to_string(),
    });
    save_app_data(&mut data)?;
    Ok(data)
}

#[tauri::command]
fn rename_face_expression_cmd(id: String, label: String) -> Result<AppData, String> {
    let clean_label = label.trim();
    if clean_label.is_empty() {
        return Err("O nome da expressão não pode ficar vazio.".into());
    }
    let mut data = load_app_data()?;
    if let Some(item) = data.face_expressions.iter_mut().find(|e| e.id == id) {
        item.label = clean_label.to_string();
    }
    save_app_data(&mut data)?;
    Ok(data)
}

#[tauri::command]
fn remove_face_expression_cmd(id: String) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    if let Some(pos) = data.face_expressions.iter().position(|e| e.id == id) {
        let removed = data.face_expressions.remove(pos);
        let _ = fs::remove_file(&removed.path);
    }
    save_app_data(&mut data)?;
    Ok(data)
}

#[tauri::command]
async fn extract_video_frame_cmd(media_path: String, timestamp_sec: f64) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let frame = extract_video_frame(&media_path, timestamp_sec)?;
        Ok(frame.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Erro interno extraindo frame: {e}"))?
}

#[tauri::command]
fn import_thumbnail_reference_cmd(
    media_path: String,
    source_path: String,
) -> Result<String, String> {
    let dest = import_reference_image(&media_path, &source_path)?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn delete_thumbnail_file_cmd(media_path: String, file_path: String) -> Result<(), String> {
    delete_thumbnail_file(&media_path, &file_path)
}

#[tauri::command]
fn open_thumbnail_dir_cmd(media_path: String) -> Result<String, String> {
    let dir = episode_thumbnail_dir(&media_path)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta .creator/thumbnail: {e}"))?;
    let dir_str = dir.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        no_window_command("cmd")
            .args(["/C", "start", "", &dir_str])
            .spawn()
            .map_err(|e| format!("Erro ao abrir pasta .creator/thumbnail: {e}"))?;
    }
    Ok(dir_str)
}

#[tauri::command]
fn copy_file_cmd(source: String, destination: String) -> Result<String, String> {
    let dest = Path::new(&destination);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Erro ao criar pasta destino: {e}"))?;
    }
    fs::copy(&source, dest).map_err(|e| format!("Erro ao salvar imagem: {e}"))?;
    Ok(destination)
}

#[tauri::command]
fn probe_media_cmd(media_path: String) -> Result<MediaInfo, String> {
    probe_media(&media_path)
}

#[tauri::command]
fn scan_episode_files_cmd(media_path: String) -> Result<EpisodeFilesScan, String> {
    scan_episode_files(&media_path)
}

#[tauri::command]
fn prepare_audio_preview_cmd(
    media_path: String,
    track_number: u32,
    start_sec: f64,
    duration_sec: f64,
) -> Result<String, String> {
    let clip = prepare_audio_preview_clip(&media_path, track_number, start_sec, duration_sec)?;
    Ok(clip.to_string_lossy().to_string())
}

#[tauri::command]
fn save_text_file_cmd(path: String, content: String) -> Result<String, String> {
    let p = Path::new(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Erro criando pasta: {e}"))?;
    }
    fs::write(p, content).map_err(|e| format!("Erro salvando arquivo: {e}"))?;
    Ok(path)
}

#[tauri::command]
fn read_text_file_cmd(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("Erro lendo arquivo: {e}"))
}

#[tauri::command]
fn open_path_cmd(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        no_window_command("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| format!("Erro ao abrir caminho: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn start_transcription_cmd(
    app: AppHandle,
    state: State<'_, WorkerState>,
    req: TranscribeRequest,
) -> Result<(), String> {
    let pid_arc = state.active_pid.clone();
    std::thread::spawn(move || {
        let _ = run_transcription_job(app, pid_arc, req);
    });
    Ok(())
}

#[tauri::command]
fn cancel_transcription_cmd(state: State<'_, WorkerState>) -> Result<(), String> {
    cancel_active_worker(&state.active_pid)
}

#[tauri::command]
async fn generate_youtube_seo_cmd(mut req: SeoRequest) -> Result<Value, String> {
    let data = load_app_data()?;
    let api_key = data.settings.gemini_api_key;
    if req.custom_prompt_title.as_deref().unwrap_or("").trim().is_empty() {
        req.custom_prompt_title = Some(data.settings.prompt_seo_title);
    }
    if req.custom_prompt_description.as_deref().unwrap_or("").trim().is_empty() {
        req.custom_prompt_description = Some(data.settings.prompt_seo_description);
    }
    if req.custom_prompt_moments.as_deref().unwrap_or("").trim().is_empty() {
        req.custom_prompt_moments = Some(data.settings.prompt_seo_moments);
    }
    tauri::async_runtime::spawn_blocking(move || run_gemini_seo(&api_key, &req))
        .await
        .map_err(|e| format!("Erro interno na thread SEO: {e}"))?
}

#[tauri::command]
async fn test_gemini_cmd(api_key: String, model: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_test_gemini(&api_key, &model))
        .await
        .map_err(|e| format!("Erro interno testando Gemini: {e}"))?
}

#[tauri::command]
async fn generate_thumbnail_cmd(mut req: ThumbnailRequest) -> Result<Value, String> {
    let data = load_app_data()?;
    let api_key = data.settings.gemini_api_key;
    if req.custom_prompt.as_deref().unwrap_or("").trim().is_empty() {
        req.custom_prompt = Some(data.settings.prompt_thumbnail);
    }
    tauri::async_runtime::spawn_blocking(move || run_gemini_thumbnail(&api_key, req))
        .await
        .map_err(|e| format!("Erro interno gerando thumbnail: {e}"))?
}

#[tauri::command]
async fn generate_series_info_cmd(game_name: String) -> Result<Value, String> {
    let data = load_app_data()?;
    let api_key = data.settings.gemini_api_key;
    let model = data.settings.gemini_text_model;
    let custom_prompt = data.settings.prompt_series_info;
    tauri::async_runtime::spawn_blocking(move || {
        let mut val = run_generate_series_info(&api_key, &model, &game_name, Some(&custom_prompt))?;
        let cover_path = val
            .get("cover_url")
            .and_then(|v| v.as_str())
            .filter(|u| !u.trim().is_empty())
            .and_then(|u| save_series_cover_from_source(u).ok())
            .unwrap_or_default();
        if let Some(obj) = val.as_object_mut() {
            obj.insert("cover_path".to_string(), Value::String(cover_path));
        }
        Ok(val)
    })
    .await
    .map_err(|e| format!("Erro interno gerando resumo do jogo: {e}"))?
}

#[tauri::command]
async fn run_audio_master_cmd(
    app: AppHandle,
    state: State<'_, AudioMasterState>,
    req: AudioMasterRequest,
) -> Result<AudioMasterResult, String> {
    let audio_state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_audio_master(Some(&app), Some(&audio_state), &req)
    })
    .await
    .map_err(|e| format!("Erro interno na masterização de áudio: {e}"))?
}

#[tauri::command]
fn cancel_audio_master_cmd(state: State<'_, AudioMasterState>) -> Result<(), String> {
    state.cancel()
}

#[tauri::command]
async fn prepare_master_preview_cmd(
    media_path: String,
    game_track: u32,
    mic_track: u32,
    start_sec: f64,
    preset: Option<AudioPreset>,
) -> Result<AudioPreviewPair, String> {
    let p = preset.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        prepare_master_preview(&media_path, game_track, mic_track, start_sec, &p)
    })
    .await
    .map_err(|e| format!("Erro interno na prévia de áudio: {e}"))?
}

fn validate_client_secret_json_str(content: &str) -> Result<(), String> {
    let parsed: Value = serde_json::from_str(content)
        .map_err(|e| format!("Arquivo JSON inválido: {e}"))?;
    let section = parsed
        .get("installed")
        .or_else(|| parsed.get("web"))
        .and_then(|v| v.as_object())
        .ok_or_else(|| {
            "O arquivo não parece ser um client_secret.json válido do Google Cloud (seção 'installed' ou 'web' ausente).".to_string()
        })?;
    let client_id = section
        .get("client_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let client_secret = section
        .get("client_secret")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if client_id.is_empty() || client_secret.is_empty() {
        return Err("client_secret.json incompleto (client_id ou client_secret ausente).".to_string());
    }
    Ok(())
}

#[tauri::command]
async fn import_youtube_client_secret_cmd(source_path: String) -> Result<Value, String> {
    let content = fs::read_to_string(&source_path)
        .map_err(|e| format!("Erro ao ler client_secret.json: {e}"))?;
    validate_client_secret_json_str(&content)?;
    let dest = youtube_client_secret_path()?;
    fs::write(&dest, content)
        .map_err(|e| format!("Erro ao salvar client_secret.json: {e}"))?;
    let token = youtube_token_path()?;
    let drive_token = drive_token_path()?;
    tauri::async_runtime::spawn_blocking(move || run_youtube_status(&dest, &token, &drive_token))
        .await
        .map_err(|e| format!("Erro interno verificando status do YouTube: {e}"))?
}

#[tauri::command]
fn remove_youtube_client_secret_cmd() -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    let drive_token = drive_token_path()?;
    let sync_state = sync_state_path()?;
    if secret.exists() {
        let _ = fs::remove_file(&secret);
    }
    if token.exists() {
        let _ = fs::remove_file(&token);
    }
    if drive_token.exists() {
        let _ = fs::remove_file(&drive_token);
    }
    if sync_state.exists() {
        let _ = fs::remove_file(&sync_state);
    }
    Ok(serde_json::json!({
        "has_client_secret": false,
        "connected": false,
        "drive_connected": false
    }))
}

#[tauri::command]
async fn get_youtube_status_cmd() -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    let drive_token = drive_token_path()?;
    tauri::async_runtime::spawn_blocking(move || run_youtube_status(&secret, &token, &drive_token))
        .await
        .map_err(|e| format!("Erro interno verificando Conta Google: {e}"))?
}

#[tauri::command]
async fn connect_youtube_cmd() -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    let drive_token = drive_token_path()?;
    tauri::async_runtime::spawn_blocking(move || run_youtube_connect(&secret, &token, &drive_token))
        .await
        .map_err(|e| format!("Erro interno conectando YouTube: {e}"))?
}

#[tauri::command]
async fn disconnect_youtube_cmd() -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    let drive_token = drive_token_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        run_youtube_disconnect(&secret, &token, &drive_token)
    })
    .await
    .map_err(|e| format!("Erro interno desconectando YouTube: {e}"))?
}

#[tauri::command]
async fn connect_google_drive_cmd() -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    let drive_token = drive_token_path()?;
    tauri::async_runtime::spawn_blocking(move || run_drive_connect(&secret, &drive_token, &token))
        .await
        .map_err(|e| format!("Erro interno conectando Google Drive: {e}"))?
}

#[tauri::command]
async fn disconnect_google_drive_cmd() -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    let drive_token = drive_token_path()?;
    let sync_state = sync_state_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        let res = run_drive_disconnect(&secret, &drive_token, &token)?;
        if sync_state.exists() {
            let _ = fs::remove_file(&sync_state);
        }
        Ok(res)
    })
    .await
    .map_err(|e| format!("Erro interno desconectando Google Drive: {e}"))?
}

#[tauri::command]
async fn sync_google_drive_cmd(
    state: State<'_, DriveSyncState>,
    mode: Option<String>,
) -> Result<Value, String> {
    let sync_mode = match mode.as_deref().unwrap_or("auto") {
        "push" => "push",
        "pull" => "pull",
        _ => "auto",
    }
    .to_string();
    let sync_lock = state.lock.clone();
    let secret = youtube_client_secret_path()?;
    let drive_token = drive_token_path()?;
    let app_dir = app_data_dir()?;

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = sync_lock
            .lock()
            .map_err(|_| "Erro interno ao bloquear sincronização.".to_string())?;
        ensure_portable_config_on_disk()?;
        let sync_result = run_drive_sync(&secret, &drive_token, &app_dir, &sync_mode)?;
        let app_data = load_app_data()?;
        Ok(serde_json::json!({
            "sync": sync_result,
            "app_data": app_data
        }))
    })
    .await
    .map_err(|e| format!("Erro interno na sincronização do Google Drive: {e}"))?
}

#[tauri::command]
fn get_drive_sync_state_cmd() -> Result<Value, String> {
    let path = sync_state_path()?;
    if !path.exists() {
        return Ok(Value::Null);
    }
    let content =
        fs::read_to_string(&path).map_err(|e| format!("Erro ao ler sync_state.json: {e}"))?;
    let parsed: Value = serde_json::from_str(&content).unwrap_or(Value::Null);
    Ok(parsed)
}

#[tauri::command]
async fn list_youtube_playlists_cmd() -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    tauri::async_runtime::spawn_blocking(move || run_youtube_playlists(&secret, &token))
        .await
        .map_err(|e| format!("Erro interno listando playlists do YouTube: {e}"))?
}

#[tauri::command]
async fn create_youtube_playlist_cmd(req: CreateYoutubePlaylistRequest) -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        run_youtube_create_playlist(&secret, &token, &req)
    })
    .await
    .map_err(|e| format!("Erro interno criando playlist no YouTube: {e}"))?
}

#[tauri::command]
async fn estimate_youtube_episode_cmd(
    req: EstimateYoutubeEpisodeRequest,
) -> Result<Value, String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        run_youtube_estimate_episode(&secret, &token, &req)
    })
    .await
    .map_err(|e| format!("Erro interno estimando episódio no YouTube: {e}"))?
}

#[tauri::command]
fn start_youtube_upload_cmd(
    app: AppHandle,
    state: State<'_, YoutubeUploadState>,
    req: YoutubeUploadRequest,
) -> Result<(), String> {
    let secret = youtube_client_secret_path()?;
    let token = youtube_token_path()?;
    let pid_arc = state.active_pid.clone();
    std::thread::spawn(move || {
        let _ = run_youtube_upload_job(app, pid_arc, secret, token, req);
    });
    Ok(())
}

#[tauri::command]
fn cancel_youtube_upload_cmd(state: State<'_, YoutubeUploadState>) -> Result<(), String> {
    cancel_youtube_upload(&state.active_pid)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(WorkerState::default())
        .manage(AudioMasterState::default())
        .manage(YoutubeUploadState::default())
        .manage(DriveSyncState::default())
        .invoke_handler(tauri::generate_handler![
            get_app_data,
            save_settings,
            upsert_series,
            delete_series,
            save_series_cover_cmd,
            add_face_ref_cmd,
            remove_face_ref_cmd,
            add_face_expression_cmd,
            rename_face_expression_cmd,
            remove_face_expression_cmd,
            probe_media_cmd,
            scan_episode_files_cmd,
            prepare_audio_preview_cmd,
            extract_video_frame_cmd,
            import_thumbnail_reference_cmd,
            delete_thumbnail_file_cmd,
            open_thumbnail_dir_cmd,
            save_text_file_cmd,
            read_text_file_cmd,
            copy_file_cmd,
            open_path_cmd,
            start_transcription_cmd,
            cancel_transcription_cmd,
            generate_youtube_seo_cmd,
            generate_thumbnail_cmd,
            generate_series_info_cmd,
            run_audio_master_cmd,
            cancel_audio_master_cmd,
            prepare_master_preview_cmd,
            test_gemini_cmd,
            import_youtube_client_secret_cmd,
            remove_youtube_client_secret_cmd,
            get_youtube_status_cmd,
            connect_youtube_cmd,
            disconnect_youtube_cmd,
            connect_google_drive_cmd,
            disconnect_google_drive_cmd,
            list_youtube_playlists_cmd,
            create_youtube_playlist_cmd,
            estimate_youtube_episode_cmd,
            start_youtube_upload_cmd,
            cancel_youtube_upload_cmd,
            sync_google_drive_cmd,
            get_drive_sync_state_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("erro ao executar Creator Console");
}
