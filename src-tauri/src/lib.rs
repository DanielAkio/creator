mod audio_master;
mod config;
mod media;
mod worker;

use audio_master::{
    prepare_master_preview, run_audio_master, AudioMasterRequest, AudioMasterResult,
    AudioMasterState, AudioPreset, AudioPreviewPair,
};

use config::{
    face_refs_dir, load_app_data, save_app_data, series_covers_dir, AppData, AppSettings,
    FaceExpression, SeriesProfile,
};
use media::{
    episode_creator_dir, extract_frame_strip, extract_video_clip, extract_video_frame,
    no_window_command, prepare_audio_preview_clip, probe_media, MediaInfo, StripFrame,
    VideoClipInfo,
};
use serde_json::Value;
use std::fs;
use std::path::Path;
use tauri::{AppHandle, State};
use worker::{
    cancel_active_worker, run_gemini_seo, run_gemini_thumbnail, run_generate_series_info,
    run_test_gemini, run_transcription_job, SeoRequest, ThumbnailRequest, TranscribeRequest,
    WorkerState,
};

#[tauri::command]
fn get_app_data() -> Result<AppData, String> {
    load_app_data()
}

#[tauri::command]
fn save_settings(settings: AppSettings) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    data.settings = settings;
    save_app_data(&data)?;
    Ok(data)
}

#[tauri::command]
fn upsert_series(profile: SeriesProfile) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    if let Some(existing) = data.series.iter_mut().find(|s| s.id == profile.id) {
        *existing = profile;
    } else {
        let mut p = profile;
        if p.id.trim().is_empty() {
            p.id = uuid::Uuid::new_v4().to_string();
        }
        data.series.push(p);
    }
    save_app_data(&data)?;
    Ok(data)
}

#[tauri::command]
fn delete_series(id: String) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    data.series.retain(|s| s.id != id);
    save_app_data(&data)?;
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

#[tauri::command]
async fn save_series_cover_cmd(source_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    })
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
    save_app_data(&data)?;
    Ok(data)
}

#[tauri::command]
fn remove_face_ref_cmd(path: String) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    data.face_refs.retain(|p| p != &path);
    let _ = fs::remove_file(&path);
    save_app_data(&data)?;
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
    save_app_data(&data)?;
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
    save_app_data(&data)?;
    Ok(data)
}

#[tauri::command]
fn remove_face_expression_cmd(id: String) -> Result<AppData, String> {
    let mut data = load_app_data()?;
    if let Some(pos) = data.face_expressions.iter().position(|e| e.id == id) {
        let removed = data.face_expressions.remove(pos);
        let _ = fs::remove_file(&removed.path);
    }
    save_app_data(&data)?;
    Ok(data)
}

#[tauri::command]
fn extract_video_frame_cmd(media_path: String, timestamp_sec: f64) -> Result<String, String> {
    let frame = extract_video_frame(&media_path, timestamp_sec)?;
    Ok(frame.to_string_lossy().to_string())
}

#[tauri::command]
async fn extract_video_clip_cmd(
    media_path: String,
    center_sec: f64,
    half_window_sec: Option<f64>,
) -> Result<VideoClipInfo, String> {
    let half = half_window_sec.unwrap_or(5.0);
    tauri::async_runtime::spawn_blocking(move || extract_video_clip(&media_path, center_sec, half))
        .await
        .map_err(|e| format!("Erro interno extraindo clipe: {e}"))?
}

#[tauri::command]
async fn extract_frame_strip_cmd(
    media_path: String,
    center_sec: f64,
    half_window_sec: Option<f64>,
    fps: Option<f64>,
) -> Result<Vec<StripFrame>, String> {
    let half = half_window_sec.unwrap_or(5.0);
    let rate = fps.unwrap_or(1.0);
    tauri::async_runtime::spawn_blocking(move || {
        extract_frame_strip(&media_path, center_sec, half, rate)
    })
    .await
    .map_err(|e| format!("Erro interno extraindo filmstrip: {e}"))?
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
fn save_frame_bytes_cmd(
    media_path: String,
    timestamp_sec: f64,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let dir = episode_creator_dir(&media_path)?.join("3_thumbnail").join("frames");
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta de frames: {e}"))?;

    let ts_cs = (timestamp_sec.max(0.0) * 100.0).round() as u64;
    let out = dir.join(format!("selected_{ts_cs:08}.jpg"));
    fs::write(&out, bytes).map_err(|e| format!("Erro ao salvar frame capturado: {e}"))?;
    Ok(out.to_string_lossy().to_string())
}

fn move_file_safe(src: &Path, dst: &Path) -> bool {
    if !src.is_file() {
        return false;
    }
    if let Some(parent) = dst.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if dst.exists() {
        return false;
    }
    if fs::rename(src, dst).is_ok() {
        return true;
    }
    if fs::copy(src, dst).is_ok() {
        let _ = fs::remove_file(src);
        return true;
    }
    false
}

/// Move automaticamente arquivos soltos antigos do mesmo vídeo para `<stem>_creator/`
/// (separados por etapa: `1_transcricao/`, `2_seo/`, `3_thumbnail/frames/` e `3_thumbnail/`)
/// e atualiza os caminhos dentro de `state.json`.
#[tauri::command]
fn organize_episode_files_cmd(media_path: String) -> Result<usize, String> {
    let path = Path::new(&media_path);
    let parent = path
        .parent()
        .ok_or_else(|| "Pasta do vídeo inválida.".to_string())?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("video");

    let creator_dir = episode_creator_dir(&media_path)?;
    let transcribe_dir = creator_dir.join("1_transcricao");
    let thumb_dir = creator_dir.join("3_thumbnail");
    let frames_dir = thumb_dir.join("frames");

    let mut moved: usize = 0;
    let mut path_replacements: Vec<(String, String)> = Vec::new();

    // 0. Se existir pasta intermediária `<stem>_creator/`, renomeia para `creator/`
    let legacy_stem_creator = parent.join(format!("{stem}_creator"));
    if legacy_stem_creator.is_dir() && !creator_dir.exists() {
        if fs::rename(&legacy_stem_creator, &creator_dir).is_ok() {
            path_replacements.push((
                legacy_stem_creator.to_string_lossy().to_string(),
                creator_dir.to_string_lossy().to_string(),
            ));
            moved += 1;
        }
    }

    // 1. Transcrições antigas soltas (<stem>_transcricao.txt ou <stem>_track*.txt)
    let legacy_tr = parent.join(format!("{stem}_transcricao.txt"));
    if legacy_tr.is_file() {
        let dst = transcribe_dir.join("transcricao.txt");
        if move_file_safe(&legacy_tr, &dst) {
            moved += 1;
        }
    }
    for t in 1..=6 {
        let legacy_track = parent.join(format!("{stem}_track{t}.txt"));
        if legacy_track.is_file() {
            let dst = transcribe_dir.join(if transcribe_dir.join("transcricao.txt").exists() {
                format!("track{t}.txt")
            } else {
                "transcricao.txt".to_string()
            });
            if move_file_safe(&legacy_track, &dst) {
                moved += 1;
            }
        }
    }

    // 2. Pasta antiga `<stem>_frames/` -> `<stem>_creator/3_thumbnail/frames/`
    let legacy_frames_dir = parent.join(format!("{stem}_frames"));
    if legacy_frames_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&legacy_frames_dir) {
            for entry in entries.flatten() {
                let src = entry.path();
                if src.is_file() {
                    if let Some(fname) = src.file_name() {
                        let dst = frames_dir.join(fname);
                        if move_file_safe(&src, &dst) {
                            path_replacements.push((
                                src.to_string_lossy().to_string(),
                                dst.to_string_lossy().to_string(),
                            ));
                            moved += 1;
                        }
                    }
                }
            }
        }
        let _ = fs::remove_dir(&legacy_frames_dir);
    }

    // 3. Thumbnails antigas soltas (`<stem>_thumb_*.jpg` / `.png`) -> `<stem>_creator/3_thumbnail/`
    let thumb_prefix = format!("{stem}_thumb_");
    if let Ok(entries) = fs::read_dir(parent) {
        for entry in entries.flatten() {
            let src = entry.path();
            if !src.is_file() {
                continue;
            }
            if let Some(fname) = src.file_name().and_then(|n| n.to_str()) {
                if let Some(rest) = fname.strip_prefix(&thumb_prefix) {
                    let dst = thumb_dir.join(format!("thumb_{rest}"));
                    if move_file_safe(&src, &dst) {
                        path_replacements.push((
                            src.to_string_lossy().to_string(),
                            dst.to_string_lossy().to_string(),
                        ));
                        moved += 1;
                    }
                }
            }
        }
    }

    // 4. Estado antigo `<stem>_creator_state.json` -> `<stem>_creator/state.json`
    let legacy_state = parent.join(format!("{stem}_creator_state.json"));
    let new_state = creator_dir.join("state.json");
    if legacy_state.is_file() && move_file_safe(&legacy_state, &new_state) {
        moved += 1;
    }

    // Atualiza referências de caminho dentro de `state.json` se algum arquivo/pasta foi movido
    if !path_replacements.is_empty() && new_state.is_file() {
        if let Ok(mut content) = fs::read_to_string(&new_state) {
            for (old_p, new_p) in &path_replacements {
                let old_json = serde_json::to_string(old_p).unwrap_or_default();
                let new_json = serde_json::to_string(new_p).unwrap_or_default();
                let old_inner = old_json.trim_matches('"');
                let new_inner = new_json.trim_matches('"');
                if !old_inner.is_empty() && !new_inner.is_empty() {
                    content = content.replace(old_inner, new_inner);
                }
            }
            let _ = fs::write(&new_state, content);
        }
    }

    Ok(moved)
}

#[tauri::command]
fn probe_media_cmd(media_path: String) -> Result<MediaInfo, String> {
    probe_media(&media_path)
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
    if req.custom_prompt.as_deref().unwrap_or("").trim().is_empty() {
        req.custom_prompt = Some(data.settings.prompt_seo);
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
        run_generate_series_info(&api_key, &model, &game_name, Some(&custom_prompt))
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(WorkerState::default())
        .manage(AudioMasterState::default())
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
            prepare_audio_preview_cmd,
            extract_video_frame_cmd,
            extract_video_clip_cmd,
            extract_frame_strip_cmd,
            save_text_file_cmd,
            read_text_file_cmd,
            copy_file_cmd,
            save_frame_bytes_cmd,
            organize_episode_files_cmd,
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
        ])
        .run(tauri::generate_context!())
        .expect("erro ao executar Creator Console");
}
