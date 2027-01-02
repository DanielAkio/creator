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
    delete_thumbnail_file, episode_creator_dir, episode_thumbnail_dir, extract_video_frame,
    import_reference_image, prepare_audio_preview_clip, probe_media, scan_episode_files,
    system32_command, EpisodeFilesScan, MediaFileLocks, MediaInfo,
};
use serde_json::Value;
use std::fs::{self, File};
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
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

const MAX_COVER_DOWNLOAD_BYTES: u64 = 15 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES: u64 = 20 * 1024 * 1024;
const ALLOWED_OPEN_URL_HOSTS: [&str; 4] = [
    "youtu.be",
    "youtube.com",
    "www.youtube.com",
    "studio.youtube.com",
];
const BLOCKED_OPEN_EXTENSIONS: [&str; 23] = [
    "exe", "bat", "cmd", "com", "msi", "msp", "ps1", "psm1", "psd1", "vbs", "vbe", "js", "jse",
    "wsf", "wsh", "scr", "pif", "hta", "lnk", "reg", "cpl", "dll", "jar",
];
const ALLOWED_IMAGE_EXTENSIONS: [&str; 4] = ["jpg", "jpeg", "png", "webp"];
const ALLOWED_TEXT_EXTENSIONS: [&str; 2] = ["txt", "json"];

#[derive(Debug, PartialEq, Eq)]
enum OpenTarget {
    Url(String),
    Path(String),
}

fn validate_open_target(raw: &str) -> Result<OpenTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.contains('\r') || trimmed.contains('\n')
    {
        return Err("Caminho ou URL inválido.".to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    if let Some(after_scheme) = lower.strip_prefix("https://") {
        let authority_end = after_scheme
            .find(['/', '?', '#'])
            .unwrap_or(after_scheme.len());
        let authority = &after_scheme[..authority_end];
        if authority.is_empty() || authority.contains('@') || authority.chars().any(char::is_whitespace)
        {
            return Err("URL inválida.".to_string());
        }
        let host = if authority.starts_with('[') {
            return Err("URL com IP literal não é permitida.".to_string());
        } else {
            authority.split(':').next().unwrap_or("")
        };
        if !ALLOWED_OPEN_URL_HOSTS.contains(&host) {
            return Err(format!("Domínio de URL não permitido: {host}"));
        }
        return Ok(OpenTarget::Url(trimmed.to_string()));
    }

    if lower.contains("://")
        || lower.starts_with("http:")
        || lower.starts_with("file:")
        || lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("ms-")
        || lower.starts_with("vbscript:")
    {
        return Err("Esquema de URL não permitido.".to_string());
    }

    let path = Path::new(trimmed);
    if !path.exists() {
        return Err(format!("Caminho não encontrado: {trimmed}"));
    }
    if path.is_file() {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if BLOCKED_OPEN_EXTENSIONS.contains(&ext.as_str()) {
            return Err(format!(
                "Não é permitido abrir arquivos executáveis ou scripts (.{ext})."
            ));
        }
    }
    Ok(OpenTarget::Path(trimmed.to_string()))
}

fn has_parent_dir_component(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::ParentDir))
}

fn normalize_path_for_prefix_cmp(path: &Path) -> String {
    let raw = if let Ok(canon) = path.canonicalize() {
        canon.to_string_lossy().to_string()
    } else if let Some(parent) = path.parent() {
        let mut ancestor = parent;
        let mut tail: Vec<std::ffi::OsString> = Vec::new();
        if let Some(name) = path.file_name() {
            tail.push(name.to_os_string());
        }
        while !ancestor.exists() {
            if let Some(name) = ancestor.file_name() {
                tail.push(name.to_os_string());
            }
            match ancestor.parent() {
                Some(p) if p != ancestor => ancestor = p,
                _ => break,
            }
        }
        let mut base = ancestor
            .canonicalize()
            .unwrap_or_else(|_| ancestor.to_path_buf());
        for seg in tail.into_iter().rev() {
            base.push(seg);
        }
        base.to_string_lossy().to_string()
    } else {
        path.to_string_lossy().to_string()
    };

    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let normalized = stripped.replace('/', r"\").trim_end_matches('\\').to_string();
    #[cfg(target_os = "windows")]
    {
        normalized.to_ascii_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        normalized
    }
}

fn is_inside_dir(path: &Path, dir: &Path) -> bool {
    let p_norm = normalize_path_for_prefix_cmp(path);
    let d_norm = normalize_path_for_prefix_cmp(dir);
    if d_norm.is_empty() {
        return false;
    }
    if p_norm == d_norm {
        return true;
    }
    let sep = r"\";
    let prefix = format!("{d_norm}{sep}");
    p_norm.starts_with(&prefix)
}

fn validate_safe_text_file_path(path: &str, blocked_dir: &Path) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Caminho de arquivo inválido.".to_string());
    }
    let p = Path::new(trimmed);
    if has_parent_dir_component(p) {
        return Err("Caminho de arquivo não pode conter '..'.".to_string());
    }
    if is_inside_dir(p, blocked_dir) {
        return Err("Acesso direto à pasta de configurações/tokens não é permitido.".to_string());
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !ALLOWED_TEXT_EXTENSIONS.contains(&ext.as_str()) {
        return Err("Apenas arquivos .txt ou .json são permitidos.".to_string());
    }
    Ok(p.to_path_buf())
}

fn validate_safe_image_copy(
    source: &str,
    destination: &str,
    blocked_dir: &Path,
) -> Result<(PathBuf, PathBuf), String> {
    let src_trimmed = source.trim();
    let dst_trimmed = destination.trim();
    if src_trimmed.is_empty()
        || dst_trimmed.is_empty()
        || src_trimmed.contains('\0')
        || dst_trimmed.contains('\0')
    {
        return Err("Caminho de imagem inválido.".to_string());
    }
    let src = Path::new(src_trimmed);
    let dst = Path::new(dst_trimmed);
    if has_parent_dir_component(src) || has_parent_dir_component(dst) {
        return Err("Caminho de imagem não pode conter '..'.".to_string());
    }
    if is_inside_dir(src, blocked_dir) || is_inside_dir(dst, blocked_dir) {
        return Err("Não é permitido copiar imagens diretamente da/para a pasta de configurações.".to_string());
    }
    let src_ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let dst_ext = dst
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !ALLOWED_IMAGE_EXTENSIONS.contains(&src_ext.as_str())
        || !ALLOWED_IMAGE_EXTENSIONS.contains(&dst_ext.as_str())
    {
        return Err("Apenas imagens .jpg, .jpeg, .png ou .webp são permitidas.".to_string());
    }
    if !src.is_file() {
        return Err(format!("Imagem de origem não encontrada: {src_trimmed}"));
    }
    Ok((src.to_path_buf(), dst.to_path_buf()))
}

fn safe_remove_inside_dir(target: &str, allowed_dir: &Path) -> Result<(), String> {
    let dir_canon = allowed_dir
        .canonicalize()
        .map_err(|_| "Pasta permitida não encontrada.".to_string())?;
    let target_canon = Path::new(target)
        .canonicalize()
        .map_err(|e| format!("Arquivo não encontrado: {e}"))?;
    if !target_canon.is_file() || target_canon.parent() != Some(dir_canon.as_path()) {
        return Err("Só é permitido remover arquivos dentro da pasta autorizada.".to_string());
    }
    fs::remove_file(&target_canon).map_err(|e| format!("Erro ao remover arquivo: {e}"))
}

fn allow_episode_creator_asset_scope(app: &AppHandle, media_path: &str) {
    if let Ok(creator_dir) = episode_creator_dir(media_path) {
        let _ = app
            .asset_protocol_scope()
            .allow_directory(&creator_dir, true);
    }
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_ipv4(v4),
        IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    let is_cgnat = octets[0] == 100 && (64..=127).contains(&octets[1]);
    let is_reserved = octets[0] >= 240;
    !(ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || is_cgnat
        || is_reserved)
}

fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_ipv4(v4);
    }
    let segs = ip.segments();
    let is_unique_local = (segs[0] & 0xfe00) == 0xfc00;
    let is_unicast_link_local = (segs[0] & 0xffc0) == 0xfe80;
    !(ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || is_unique_local
        || is_unicast_link_local)
}

fn validate_public_https_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.contains('\0') || trimmed.contains('\r') || trimmed.contains('\n') {
        return Err("URL inválida.".to_string());
    }
    let Some(rest) = trimmed.strip_prefix("https://") else {
        return Err("Apenas URLs HTTPS são permitidas para baixar capas.".to_string());
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() || authority.contains('@') || authority.chars().any(char::is_whitespace)
    {
        return Err("URL HTTPS inválida.".to_string());
    }

    let (host, port) = if let Some(after_open) = authority.strip_prefix('[') {
        let close_idx = after_open
            .find(']')
            .ok_or_else(|| "Host IPv6 inválido na URL.".to_string())?;
        let ipv6_host = &after_open[..close_idx];
        let remainder = &after_open[close_idx + 1..];
        let port = if remainder.is_empty() {
            443
        } else if let Some(p_str) = remainder.strip_prefix(':') {
            p_str
                .parse::<u16>()
                .map_err(|_| "Porta inválida na URL.".to_string())?
        } else {
            return Err("Autoridade inválida na URL.".to_string());
        };
        (ipv6_host, port)
    } else if let Some((h, p_str)) = authority.rsplit_once(':') {
        let port = p_str
            .parse::<u16>()
            .map_err(|_| "Porta inválida na URL.".to_string())?;
        (h, port)
    } else {
        (authority, 443)
    };

    let host_lower = host.to_ascii_lowercase();
    if host_lower.is_empty()
        || host_lower == "localhost"
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
    {
        return Err("Host local ou interno não é permitido.".to_string());
    }

    if let Ok(ip) = host.parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err("Endereços IP privados ou locais não são permitidos.".to_string());
        }
        return Ok(());
    }

    let addrs: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("Não foi possível resolver o host '{host}': {e}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("Host '{host}' não resolveu para nenhum endereço IP."));
    }
    for addr in addrs {
        if !is_public_ip(addr.ip()) {
            return Err("A URL aponta para um endereço IP privado ou local não permitido.".to_string());
        }
    }
    Ok(())
}

fn save_series_cover_from_source(source_path: &str) -> Result<String, String> {
    let trimmed = source_path.trim();
    if trimmed.is_empty() {
        return Err("Informe um arquivo ou URL de imagem.".to_string());
    }

    let covers_dir = series_covers_dir()?;

    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") {
        return Err("Apenas URLs HTTPS são permitidas para baixar capas.".to_string());
    }

    if lower.starts_with("https://") {
        validate_public_https_url(trimmed)?;
        let tmp_path = covers_dir.join(format!("tmp_{}.bin", uuid::Uuid::new_v4()));
        let max_size_arg = MAX_COVER_DOWNLOAD_BYTES.to_string();
        let out = system32_command("curl.exe")
            .args([
                "-fsSL",
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "--max-redirs",
                "3",
                "--max-filesize",
                &max_size_arg,
                "--max-time",
                "25",
                "-A",
                "Mozilla/5.0",
                "-o",
                tmp_path.to_str().ok_or("Caminho temporário inválido")?,
                "--",
                trimmed,
            ])
            .output()
            .map_err(|e| format!("Erro ao baixar imagem: {e}"))?;

        if !out.status.success() || !tmp_path.is_file() {
            let _ = fs::remove_file(&tmp_path);
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(format!("Falha ao baixar imagem da URL: {}", err.trim()));
        }

        let file_len = fs::metadata(&tmp_path)
            .map(|m| m.len())
            .unwrap_or(u64::MAX);
        if file_len > MAX_COVER_DOWNLOAD_BYTES {
            let _ = fs::remove_file(&tmp_path);
            return Err("A imagem baixada excede o limite máximo de 15 MB.".to_string());
        }

        let mut head = Vec::with_capacity(16);
        let read_res = File::open(&tmp_path).and_then(|f| f.take(16).read_to_end(&mut head));
        if let Err(e) = read_res {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Erro ao ler imagem baixada: {e}"));
        }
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
    let refs_dir = face_refs_dir()?;
    let in_list = data.face_refs.iter().any(|p| p == &path);
    if !in_list {
        safe_remove_inside_dir(&path, &refs_dir)?;
    } else if Path::new(&path).exists() {
        safe_remove_inside_dir(&path, &refs_dir)?;
    }
    data.face_refs.retain(|p| p != &path);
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
        if Path::new(&removed.path).exists() {
            let refs_dir = face_refs_dir()?;
            safe_remove_inside_dir(&removed.path, &refs_dir)?;
        }
    }
    save_app_data(&mut data)?;
    Ok(data)
}

#[tauri::command]
async fn extract_video_frame_cmd(
    app: AppHandle,
    media_path: String,
    timestamp_sec: f64,
) -> Result<String, String> {
    allow_episode_creator_asset_scope(&app, &media_path);
    tauri::async_runtime::spawn_blocking(move || {
        let frame = extract_video_frame(&media_path, timestamp_sec)?;
        Ok(frame.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Erro interno extraindo frame: {e}"))?
}

#[tauri::command]
fn import_thumbnail_reference_cmd(
    app: AppHandle,
    media_path: String,
    source_path: String,
) -> Result<String, String> {
    allow_episode_creator_asset_scope(&app, &media_path);
    let dest = import_reference_image(&media_path, &source_path)?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn delete_thumbnail_file_cmd(media_path: String, file_path: String) -> Result<(), String> {
    delete_thumbnail_file(&media_path, &file_path)
}

#[tauri::command]
fn open_thumbnail_dir_cmd(app: AppHandle, media_path: String) -> Result<String, String> {
    let dir = episode_thumbnail_dir(&media_path)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta .creator/thumbnail: {e}"))?;
    let dir_str = dir.to_string_lossy().to_string();
    app.opener()
        .open_path(&dir_str, None::<&str>)
        .map_err(|e| format!("Erro ao abrir pasta .creator/thumbnail: {e}"))?;
    Ok(dir_str)
}

#[tauri::command]
fn copy_file_cmd(source: String, destination: String) -> Result<String, String> {
    let app_dir = app_data_dir()?;
    let (src, dest) = validate_safe_image_copy(&source, &destination, &app_dir)?;
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Erro ao criar pasta destino: {e}"))?;
    }
    fs::copy(&src, &dest).map_err(|e| format!("Erro ao salvar imagem: {e}"))?;
    Ok(destination)
}

#[tauri::command]
fn probe_media_cmd(app: AppHandle, media_path: String) -> Result<MediaInfo, String> {
    allow_episode_creator_asset_scope(&app, &media_path);
    probe_media(&media_path)
}

#[tauri::command]
fn scan_episode_files_cmd(app: AppHandle, media_path: String) -> Result<EpisodeFilesScan, String> {
    allow_episode_creator_asset_scope(&app, &media_path);
    scan_episode_files(&media_path)
}

#[tauri::command]
fn prepare_audio_preview_cmd(
    app: AppHandle,
    media_path: String,
    track_number: u32,
    start_sec: f64,
    duration_sec: f64,
) -> Result<String, String> {
    allow_episode_creator_asset_scope(&app, &media_path);
    let clip = prepare_audio_preview_clip(&media_path, track_number, start_sec, duration_sec)?;
    Ok(clip.to_string_lossy().to_string())
}

#[tauri::command]
fn save_text_file_cmd(path: String, content: String) -> Result<String, String> {
    let app_dir = app_data_dir()?;
    let p = validate_safe_text_file_path(&path, &app_dir)?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Erro criando pasta: {e}"))?;
    }
    fs::write(&p, content).map_err(|e| format!("Erro salvando arquivo: {e}"))?;
    Ok(path)
}

#[tauri::command]
fn read_text_file_cmd(path: String) -> Result<String, String> {
    let app_dir = app_data_dir()?;
    let p = validate_safe_text_file_path(&path, &app_dir)?;
    let meta = fs::metadata(&p).map_err(|e| format!("Erro lendo arquivo: {e}"))?;
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err("O arquivo excede o limite máximo permitido de 20 MB.".to_string());
    }
    fs::read_to_string(&p).map_err(|e| format!("Erro lendo arquivo: {e}"))
}

#[tauri::command]
fn open_path_cmd(app: AppHandle, path: String) -> Result<(), String> {
    match validate_open_target(&path)? {
        OpenTarget::Url(url) => app
            .opener()
            .open_url(&url, None::<&str>)
            .map_err(|e| format!("Erro ao abrir URL: {e}")),
        OpenTarget::Path(local_path) => app
            .opener()
            .open_path(&local_path, None::<&str>)
            .map_err(|e| format!("Erro ao abrir caminho: {e}")),
    }
}

#[tauri::command]
fn start_transcription_cmd(
    app: AppHandle,
    state: State<'_, WorkerState>,
    media_locks: State<'_, MediaFileLocks>,
    req: TranscribeRequest,
) -> Result<(), String> {
    let pid_arc = state.active_pid.clone();
    let locks = media_locks.inner().clone();
    std::thread::spawn(move || {
        let _ = run_transcription_job(app, pid_arc, locks, req);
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
async fn generate_thumbnail_cmd(app: AppHandle, mut req: ThumbnailRequest) -> Result<Value, String> {
    let data = load_app_data()?;
    let api_key = data.settings.gemini_api_key;
    if req.custom_prompt.as_deref().unwrap_or("").trim().is_empty() {
        req.custom_prompt = Some(data.settings.prompt_thumbnail);
    }
    if let Some(out_path) = req.output_path.as_deref().filter(|s| !s.trim().is_empty()) {
        if let Some(parent) = Path::new(out_path).parent() {
            if let Ok(app_dir) = app_data_dir() {
                if !is_inside_dir(parent, &app_dir) {
                    let _ = app
                        .asset_protocol_scope()
                        .allow_directory(parent, true);
                }
            }
        }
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
    media_locks: State<'_, MediaFileLocks>,
    req: AudioMasterRequest,
) -> Result<AudioMasterResult, String> {
    let audio_state = state.inner().clone();
    let locks = media_locks.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_audio_master(Some(&app), Some(&audio_state), Some(&locks), &req)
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
    app: AppHandle,
    media_path: String,
    game_track: u32,
    mic_track: u32,
    start_sec: f64,
    preset: Option<AudioPreset>,
) -> Result<AudioPreviewPair, String> {
    allow_episode_creator_asset_scope(&app, &media_path);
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
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let mut safe_dirs = Vec::new();
            if let Ok(d) = series_covers_dir() {
                safe_dirs.push(d);
            }
            if let Ok(d) = face_refs_dir() {
                safe_dirs.push(d);
            }
            let tmp = std::env::temp_dir();
            for sub in [
                "creator_console_previews",
                "creator_console_master_preview",
                "creator_console_thumbs",
            ] {
                let d = tmp.join(sub);
                let _ = fs::create_dir_all(&d);
                safe_dirs.push(d);
            }
            let scope = app.asset_protocol_scope();
            for dir in safe_dirs {
                let _ = scope.allow_directory(&dir, true);
            }
            Ok(())
        })
        .manage(WorkerState::default())
        .manage(AudioMasterState::default())
        .manage(MediaFileLocks::default())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_open_target_allows_safe_urls_and_paths_and_blocks_dangerous_inputs() {
        assert_eq!(
            validate_open_target("https://youtu.be/abc123").unwrap(),
            OpenTarget::Url("https://youtu.be/abc123".into())
        );
        assert_eq!(
            validate_open_target("https://studio.youtube.com/video/abc/edit").unwrap(),
            OpenTarget::Url("https://studio.youtube.com/video/abc/edit".into())
        );

        assert!(validate_open_target("https://evil.example.com/phish").is_err());
        assert!(validate_open_target("https://youtu.be@evil.example.com/x").is_err());
        assert!(validate_open_target("http://youtu.be/abc123").is_err());
        assert!(validate_open_target("file:///C:/Windows/win.ini").is_err());
        assert!(validate_open_target("javascript:alert(1)").is_err());
        assert!(validate_open_target("https://youtu.be/a\r\nb").is_err());

        let tmp = std::env::temp_dir().join(format!("cc_open_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let safe_txt = tmp.join("transcricao.txt");
        fs::write(&safe_txt, "ok").unwrap();
        let bad_bat = tmp.join("evil.bat");
        fs::write(&bad_bat, "@echo off").unwrap();
        let bad_exe = tmp.join("evil.EXE");
        fs::write(&bad_exe, "mz").unwrap();

        assert!(matches!(
            validate_open_target(safe_txt.to_str().unwrap()),
            Ok(OpenTarget::Path(_))
        ));
        assert!(matches!(
            validate_open_target(tmp.to_str().unwrap()),
            Ok(OpenTarget::Path(_))
        ));
        assert!(validate_open_target(bad_bat.to_str().unwrap()).is_err());
        assert!(validate_open_target(bad_exe.to_str().unwrap()).is_err());
        assert!(validate_open_target(tmp.join("missing.txt").to_str().unwrap()).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn validate_file_helpers_block_traversal_and_app_data_dir() {
        let tmp = std::env::temp_dir().join(format!("cc_path_test_{}", uuid::Uuid::new_v4()));
        let app_dir = tmp.join("CreatorConsole");
        let face_dir = app_dir.join("face_refs");
        let work_dir = tmp.join("episodes");
        fs::create_dir_all(&face_dir).unwrap();
        fs::create_dir_all(&work_dir).unwrap();

        // Text file validation
        let ok_txt = work_dir.join("seo.txt");
        assert!(validate_safe_text_file_path(ok_txt.to_str().unwrap(), &app_dir).is_ok());
        let ok_json = work_dir.join("youtube.json");
        assert!(validate_safe_text_file_path(ok_json.to_str().unwrap(), &app_dir).is_ok());
        assert!(validate_safe_text_file_path(
            app_dir.join("youtube_token.json").to_str().unwrap(),
            &app_dir
        )
        .is_err());
        assert!(validate_safe_text_file_path(
            work_dir.join("..").join("CreatorConsole").join("config.json").to_str().unwrap(),
            &app_dir
        )
        .is_err());
        assert!(validate_safe_text_file_path(
            work_dir.join("script.ps1").to_str().unwrap(),
            &app_dir
        )
        .is_err());

        // Image copy validation
        let src_img = work_dir.join("thumb.jpg");
        let dst_img = work_dir.join("thumb_copy.png");
        fs::write(&src_img, b"img").unwrap();
        assert!(validate_safe_image_copy(
            src_img.to_str().unwrap(),
            dst_img.to_str().unwrap(),
            &app_dir
        )
        .is_ok());
        assert!(validate_safe_image_copy(
            src_img.to_str().unwrap(),
            app_dir.join("cover.jpg").to_str().unwrap(),
            &app_dir
        )
        .is_err());
        assert!(validate_safe_image_copy(
            src_img.to_str().unwrap(),
            work_dir.join("bad.exe").to_str().unwrap(),
            &app_dir
        )
        .is_err());

        // safe_remove_inside_dir
        let ref_file = face_dir.join("face_1.jpg");
        fs::write(&ref_file, b"face").unwrap();
        let outside_file = work_dir.join("keep.jpg");
        fs::write(&outside_file, b"keep").unwrap();
        assert!(safe_remove_inside_dir(outside_file.to_str().unwrap(), &face_dir).is_err());
        assert!(outside_file.exists());
        assert!(safe_remove_inside_dir(ref_file.to_str().unwrap(), &face_dir).is_ok());
        assert!(!ref_file.exists());

        // Prefix collision check (CreatorConsole_other must NOT match CreatorConsole)
        let sibling_dir = tmp.join("CreatorConsole_other");
        let sibling_txt = sibling_dir.join("notes.txt");
        assert!(validate_safe_text_file_path(sibling_txt.to_str().unwrap(), &app_dir).is_ok());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn is_public_ip_blocks_private_loopback_link_local_and_mapped_ipv4() {
        assert!(is_public_ip("8.8.8.8".parse().unwrap()));
        assert!(is_public_ip("2606:4700:4700::1111".parse().unwrap()));

        for blocked in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.10",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
            "::1",
            "::",
            "fc00::1",
            "fe80::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
        ] {
            let ip: IpAddr = blocked.parse().unwrap();
            assert!(!is_public_ip(ip), "expected {blocked} to be blocked");
        }

        assert!(validate_public_https_url("http://8.8.8.8/a.png").is_err());
        assert!(validate_public_https_url("https://localhost/a.png").is_err());
        assert!(validate_public_https_url("https://127.0.0.1/a.png").is_err());
        assert!(validate_public_https_url("https://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_public_https_url("https://[::1]/a.png").is_err());
        assert!(validate_public_https_url("https://user@8.8.8.8/a.png").is_err());
    }
}
