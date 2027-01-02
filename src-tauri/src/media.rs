use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub fn no_window_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn system32_command(program: &str) -> Command {
    #[cfg(target_os = "windows")]
    {
        if let Ok(sys_root) = std::env::var("SystemRoot") {
            let full_path = Path::new(&sys_root).join("System32").join(program);
            if full_path.is_file() {
                let mut cmd = Command::new(full_path);
                cmd.creation_flags(CREATE_NO_WINDOW);
                return cmd;
            }
        }
    }
    no_window_command(program)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioTrack {
    pub track_number: u32,
    pub stream_index: u32,
    pub codec: String,
    pub channels: u32,
    pub sample_rate: u32,
    pub language: Option<String>,
    pub title: Option<String>,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaInfo {
    pub path: String,
    pub duration: f64,
    pub tracks: Vec<AudioTrack>,
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    format: Option<FfprobeFormat>,
    streams: Option<Vec<FfprobeStream>>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    index: Option<u32>,
    codec_name: Option<String>,
    channels: Option<u32>,
    sample_rate: Option<String>,
    tags: Option<serde_json::Map<String, serde_json::Value>>,
}

#[derive(Default)]
struct MediaLockEntry {
    readers: usize,
    writer_active: bool,
}

fn normalize_media_lock_key(media_path: &str) -> String {
    let raw = Path::new(media_path)
        .canonicalize()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| media_path.to_string());
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let normalized = stripped.replace('/', r"\");
    #[cfg(target_os = "windows")]
    {
        normalized.to_ascii_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        normalized
    }
}

#[derive(Clone, Default)]
pub struct MediaFileLocks {
    inner: Arc<(Mutex<HashMap<String, MediaLockEntry>>, Condvar)>,
}

pub struct MediaReadGuard {
    locks: MediaFileLocks,
    key: String,
}

impl Drop for MediaReadGuard {
    fn drop(&mut self) {
        let (mutex, cvar) = &*self.locks.inner;
        let mut map = mutex.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get_mut(&self.key) {
            entry.readers = entry.readers.saturating_sub(1);
            if entry.readers == 0 && !entry.writer_active {
                map.remove(&self.key);
            }
        }
        cvar.notify_all();
    }
}

pub struct MediaWriteGuard {
    locks: MediaFileLocks,
    key: String,
}

impl Drop for MediaWriteGuard {
    fn drop(&mut self) {
        let (mutex, cvar) = &*self.locks.inner;
        let mut map = mutex.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get_mut(&self.key) {
            entry.writer_active = false;
            if entry.readers == 0 {
                map.remove(&self.key);
            }
        }
        cvar.notify_all();
    }
}

impl MediaFileLocks {
    pub fn acquire_read(&self, media_path: &str) -> MediaReadGuard {
        let key = normalize_media_lock_key(media_path);
        let (mutex, cvar) = &*self.inner;
        let mut map = mutex.lock().unwrap_or_else(|e| e.into_inner());
        while map.get(&key).map(|e| e.writer_active).unwrap_or(false) {
            map = cvar.wait(map).unwrap_or_else(|e| e.into_inner());
        }
        map.entry(key.clone()).or_default().readers += 1;
        MediaReadGuard {
            locks: self.clone(),
            key,
        }
    }

    pub fn acquire_write<F>(
        &self,
        media_path: &str,
        mut on_waiting: Option<F>,
        is_cancelled: impl Fn() -> bool,
        cancel_msg: &str,
    ) -> Result<MediaWriteGuard, String>
    where
        F: FnMut(),
    {
        let key = normalize_media_lock_key(media_path);
        let (mutex, cvar) = &*self.inner;
        let mut map = mutex.lock().unwrap_or_else(|e| e.into_inner());

        while map.get(&key).map(|e| e.writer_active).unwrap_or(false) {
            if is_cancelled() {
                return Err(cancel_msg.to_string());
            }
            let (next_map, _) = cvar
                .wait_timeout(map, Duration::from_millis(100))
                .unwrap_or_else(|e| e.into_inner());
            map = next_map;
        }

        map.entry(key.clone()).or_default().writer_active = true;
        let mut notified = false;

        while map.get(&key).map(|e| e.readers > 0).unwrap_or(false) {
            if !notified {
                if let Some(cb) = on_waiting.as_mut() {
                    cb();
                }
                notified = true;
            }
            if is_cancelled() {
                if let Some(entry) = map.get_mut(&key) {
                    entry.writer_active = false;
                    if entry.readers == 0 {
                        map.remove(&key);
                    }
                }
                cvar.notify_all();
                return Err(cancel_msg.to_string());
            }
            let (next_map, _) = cvar
                .wait_timeout(map, Duration::from_millis(100))
                .unwrap_or_else(|e| e.into_inner());
            map = next_map;
        }

        Ok(MediaWriteGuard {
            locks: self.clone(),
            key,
        })
    }
}

pub fn probe_media(media_path: &str) -> Result<MediaInfo, String> {
    let path = Path::new(media_path);
    if !path.is_file() {
        return Err(format!("Arquivo não encontrado: {media_path}"));
    }

    let output = no_window_command("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration:stream=index,codec_name,channels,sample_rate:stream_tags=language,title",
            "-select_streams",
            "a",
            "-of",
            "json",
            "-i",
            media_path,
        ])
        .output()
        .map_err(|e| format!("Erro ao executar ffprobe (verifique se está no PATH): {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffprobe falhou: {}", err.trim()));
    }

    let parsed: FfprobeOutput =
        serde_json::from_slice(&output.stdout).map_err(|e| format!("JSON inválido do ffprobe: {e}"))?;

    let duration = parsed
        .format
        .and_then(|f| f.duration)
        .and_then(|d| d.parse::<f64>().ok())
        .unwrap_or(0.0)
        .max(0.0);

    let mut tracks = Vec::new();
    for (idx, s) in parsed.streams.unwrap_or_default().into_iter().enumerate() {
        let track_number = (idx + 1) as u32;
        let codec = s.codec_name.unwrap_or_else(|| "unknown".into());
        let channels = s.channels.unwrap_or(0);
        let sample_rate = s
            .sample_rate
            .and_then(|r| r.parse::<u32>().ok())
            .unwrap_or(0);

        let mut language = None;
        let mut title = None;
        if let Some(tags) = s.tags {
            for (k, v) in tags {
                if let Some(val) = v.as_str() {
                    match k.to_lowercase().as_str() {
                        "language" if val.to_lowercase() != "und" => language = Some(val.to_string()),
                        "title" if !val.trim().is_empty() => title = Some(val.to_string()),
                        _ => {}
                    }
                }
            }
        }

        let ch_label = match channels {
            1 => "mono".to_string(),
            2 => "estéreo".to_string(),
            n if n > 0 => format!("{n}ch"),
            _ => String::new(),
        };

        let mut details = vec![codec.clone()];
        if !ch_label.is_empty() {
            details.push(ch_label);
        }
        if sample_rate > 0 {
            details.push(format!("{sample_rate} Hz"));
        }
        if let Some(ref lang) = language {
            details.push(lang.clone());
        }

        let label = if let Some(ref t) = title {
            format!("Faixa {track_number} — {t} ({})", details.join(" | "))
        } else {
            format!("Faixa {track_number} ({})", details.join(" | "))
        };

        tracks.push(AudioTrack {
            track_number,
            stream_index: s.index.unwrap_or(idx as u32),
            codec,
            channels,
            sample_rate,
            language,
            title,
            label,
        });
    }

    Ok(MediaInfo {
        path: media_path.to_string(),
        duration,
        tracks,
    })
}

pub fn extract_wav_for_transcription(
    media_path: &str,
    track_number: u32,
    output_wav: &Path,
) -> Result<(), String> {
    if track_number == 0 {
        return Err("Número de faixa inválido (deve começar em 1).".into());
    }
    let map_arg = format!("0:a:{}", track_number - 1);
    let output = no_window_command("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-i",
            media_path,
            "-map",
            &map_arg,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            output_wav.to_str().ok_or("Caminho WAV inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro ao executar ffmpeg: {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg falhou ao extrair faixa {track_number}: {}", err.trim()));
    }
    Ok(())
}

pub fn prepare_audio_preview_clip(
    media_path: &str,
    track_number: u32,
    start_sec: f64,
    duration_sec: f64,
) -> Result<PathBuf, String> {
    if track_number == 0 {
        return Err("Número de faixa inválido.".into());
    }
    let temp_dir = std::env::temp_dir().join("creator_console_previews");
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("Erro ao criar pasta temp: {e}"))?;
    let clip_path = temp_dir.join(format!("preview_t{}_{}.mp3", track_number, uuid::Uuid::new_v4()));

    let map_arg = format!("0:a:{}", track_number - 1);
    let start_str = format!("{:.2}", start_sec.max(0.0));
    let dur_str = format!("{:.2}", duration_sec.clamp(5.0, 120.0));

    let output = no_window_command("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-ss",
            &start_str,
            "-t",
            &dur_str,
            "-i",
            media_path,
            "-map",
            &map_arg,
            "-vn",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "160k",
            clip_path.to_str().ok_or("Caminho de prévia inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro ao gerar prévia de áudio: {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg falhou ao gerar prévia: {}", err.trim()));
    }

    Ok(clip_path)
}

pub fn episode_creator_dir(media_path: &str) -> Result<PathBuf, String> {
    let path = Path::new(media_path);
    let parent = path
        .parent()
        .ok_or_else(|| "Não foi possível determinar a pasta do vídeo.".to_string())?;
    Ok(parent.join(".creator"))
}

pub fn episode_thumbnail_dir(media_path: &str) -> Result<PathBuf, String> {
    Ok(episode_creator_dir(media_path)?.join("thumbnail"))
}

fn persistent_frames_dir(media_path: &str) -> Result<PathBuf, String> {
    let dir = episode_thumbnail_dir(media_path)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Erro ao criar pasta .creator/thumbnail: {e}"))?;
    Ok(dir)
}

fn frame_file_for_timestamp(thumbnail_dir: &Path, timestamp_sec: f64) -> PathBuf {
    let ts_cs = (timestamp_sec.max(0.0) * 100.0).round() as u64;
    thumbnail_dir.join(format!("frame_{ts_cs:08}.jpg"))
}

pub fn extract_video_frame(media_path: &str, timestamp_sec: f64) -> Result<PathBuf, String> {
    let path = Path::new(media_path);
    if !path.is_file() {
        return Err(format!("Arquivo de vídeo não encontrado: {media_path}"));
    }

    let thumb_dir = persistent_frames_dir(media_path)?;
    let frame_path = frame_file_for_timestamp(&thumb_dir, timestamp_sec);
    if frame_path.is_file() {
        return Ok(frame_path);
    }

    let ts_str = format!("{:.2}", timestamp_sec.max(0.0));

    let output = no_window_command("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-ss",
            &ts_str,
            "-i",
            media_path,
            "-frames:v",
            "1",
            "-q:v",
            "1",
            frame_path.to_str().ok_or("Caminho de frame inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro ao extrair frame com ffmpeg: {e}"))?;

    if !output.status.success() || !frame_path.is_file() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg falhou ao extrair frame em {ts_str}s: {}", err.trim()));
    }

    Ok(frame_path)
}

/// Copia uma imagem de referência (print manual) para dentro de `.creator/thumbnail/`.
pub fn import_reference_image(media_path: &str, source_path: &str) -> Result<PathBuf, String> {
    let src = Path::new(source_path);
    if !src.is_file() {
        return Err(format!("Imagem não encontrada: {source_path}"));
    }

    let thumb_dir = persistent_frames_dir(media_path)?;
    if let (Some(src_parent), Ok(dir_canon)) = (
        src.parent().and_then(|p| p.canonicalize().ok()),
        thumb_dir.canonicalize(),
    ) {
        if src_parent == dir_canon {
            return Ok(src.to_path_buf());
        }
    }

    let orig_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or("print.png");

    let base_name = if orig_name.to_lowercase().starts_with("thumbnail_") {
        format!("print_{orig_name}")
    } else {
        orig_name.to_string()
    };

    let base_path = Path::new(&base_name);
    let stem = base_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("print");
    let ext = base_path.extension().and_then(|e| e.to_str());

    let mut dest = thumb_dir.join(&base_name);
    let mut counter: u32 = 2;
    while dest.exists() {
        let candidate = match ext {
            Some(e) if !e.is_empty() => format!("{stem}_{counter}.{e}"),
            _ => format!("{stem}_{counter}"),
        };
        dest = thumb_dir.join(candidate);
        counter += 1;
    }

    std::fs::copy(src, &dest)
        .map_err(|e| format!("Erro ao copiar imagem para .creator/thumbnail: {e}"))?;
    Ok(dest)
}

/// Remove com segurança um arquivo filho direto dentro de `.creator/thumbnail/`.
pub fn delete_thumbnail_file(media_path: &str, file_path: &str) -> Result<(), String> {
    let thumb_dir = episode_thumbnail_dir(media_path)?;
    let dir_canon = thumb_dir
        .canonicalize()
        .map_err(|_| "Pasta .creator/thumbnail não encontrada.".to_string())?;
    let target_canon = Path::new(file_path)
        .canonicalize()
        .map_err(|e| format!("Arquivo não encontrado: {e}"))?;

    if !target_canon.is_file() || target_canon.parent() != Some(dir_canon.as_path()) {
        return Err("Só é permitido remover arquivos dentro da pasta .creator/thumbnail.".into());
    }

    std::fs::remove_file(&target_canon)
        .map_err(|e| format!("Erro ao remover arquivo: {e}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScannedFrame {
    pub path: String,
    pub name: String,
    pub timestamp_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScannedThumbnail {
    pub path: String,
    pub index: u32,
    pub width: u32,
    pub height: u32,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EpisodeFilesScan {
    pub transcript_path: Option<String>,
    pub seo_path: Option<String>,
    pub youtube_path: Option<String>,
    pub reference_frames: Vec<ScannedFrame>,
    pub thumbnails: Vec<ScannedThumbnail>,
}

fn is_supported_image_ext(lower_name: &str) -> bool {
    lower_name.ends_with(".jpg")
        || lower_name.ends_with(".jpeg")
        || lower_name.ends_with(".png")
        || lower_name.ends_with(".webp")
}

/// Detecta automaticamente os arquivos já gerados para este vídeo dentro de `.creator/` e `.creator/thumbnail/`.
pub fn scan_episode_files(media_path: &str) -> Result<EpisodeFilesScan, String> {
    let dir = episode_creator_dir(media_path)?;
    if !dir.is_dir() {
        return Ok(EpisodeFilesScan::default());
    }

    let transcript_candidate = dir.join("transcricao.txt");
    let transcript_path = transcript_candidate
        .is_file()
        .then(|| transcript_candidate.to_string_lossy().to_string());

    let seo_candidate = dir.join("seo.txt");
    let seo_path = seo_candidate
        .is_file()
        .then(|| seo_candidate.to_string_lossy().to_string());

    let youtube_candidate = dir.join("youtube.json");
    let youtube_path = youtube_candidate
        .is_file()
        .then(|| youtube_candidate.to_string_lossy().to_string());

    let mut thumbnails: Vec<ScannedThumbnail> = Vec::new();
    let mut frames_with_mtime: Vec<(std::time::SystemTime, ScannedFrame)> = Vec::new();

    let thumb_dir = dir.join("thumbnail");
    if thumb_dir.is_dir() {
        let entries = std::fs::read_dir(&thumb_dir)
            .map_err(|e| format!("Erro ao listar pasta .creator/thumbnail: {e}"))?;

        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let lower = name.to_lowercase();

            if !is_supported_image_ext(&lower) {
                continue;
            }

            // Thumbnails geradas: thumbnail_{index}.(jpg|jpeg|png)
            if let Some(rest) = name.strip_prefix("thumbnail_") {
                let ext_len = if lower.ends_with(".jpg") || lower.ends_with(".png") {
                    Some(4)
                } else if lower.ends_with(".jpeg") {
                    Some(5)
                } else {
                    None
                };
                if let Some(len) = ext_len {
                    let idx_str = &rest[..rest.len().saturating_sub(len)];
                    if let Ok(index) = idx_str.parse::<u32>() {
                        if index > 0 {
                            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                            thumbnails.push(ScannedThumbnail {
                                path: path.to_string_lossy().to_string(),
                                index,
                                width: 1280,
                                height: 720,
                                size_bytes,
                            });
                            continue;
                        }
                    }
                }
            }

            // Demais imagens em .creator/thumbnail/ são frames/prints de referência
            let timestamp_sec = if lower.starts_with("frame_") && lower.ends_with(".jpg") {
                let ts_str = &lower["frame_".len()..lower.len().saturating_sub(".jpg".len())];
                ts_str.parse::<u64>().ok().map(|ts_cs| ts_cs as f64 / 100.0)
            } else {
                None
            };
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);

            frames_with_mtime.push((
                modified,
                ScannedFrame {
                    path: path.to_string_lossy().to_string(),
                    name: name.to_string(),
                    timestamp_sec,
                },
            ));
        }
    }

    thumbnails.sort_by(|a, b| b.index.cmp(&a.index));
    frames_with_mtime.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.cmp(&b.1.name)));

    Ok(EpisodeFilesScan {
        transcript_path,
        seo_path,
        youtube_path,
        reference_frames: frames_with_mtime.into_iter().map(|(_, f)| f).collect(),
        thumbnails,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scan_episode_files_returns_empty_when_creator_dir_missing() {
        let tmp = std::env::temp_dir().join(format!("cc_scan_empty_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let video = tmp.join("ep1.mkv");

        let scan = scan_episode_files(video.to_str().unwrap()).unwrap();
        assert!(scan.transcript_path.is_none());
        assert!(scan.seo_path.is_none());
        assert!(scan.youtube_path.is_none());
        assert!(scan.reference_frames.is_empty());
        assert!(scan.thumbnails.is_empty());
        assert!(!tmp.join(".creator").exists(), "Não deve criar pasta .creator durante leitura");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn scan_episode_files_detects_multiple_frames_and_thumbnails_in_subdir() {
        let tmp = std::env::temp_dir().join(format!("cc_scan_test_{}", uuid::Uuid::new_v4()));
        let creator = tmp.join(".creator");
        let thumb_dir = creator.join("thumbnail");
        std::fs::create_dir_all(&thumb_dir).unwrap();
        let video = tmp.join("ep1.mkv");

        // Arquivos na raiz de .creator
        std::fs::write(creator.join("transcricao.txt"), "[00:00:01] Oi").unwrap();
        std::fs::write(creator.join("seo.txt"), "=== TÍTULOS ===").unwrap();
        std::fs::write(creator.join("youtube.json"), r#"{"video_id":"abc123"}"#).unwrap();

        // Arquivos dentro de .creator/thumbnail
        std::fs::write(thumb_dir.join("thumbnail_1.jpg"), vec![0u8; 100]).unwrap();
        std::fs::write(thumb_dir.join("thumbnail_3.jpg"), vec![0u8; 250]).unwrap();
        std::fs::write(thumb_dir.join("frame_00117290.jpg"), vec![0u8; 32]).unwrap();
        std::fs::write(thumb_dir.join("screenshot_obs.png"), vec![0u8; 64]).unwrap();

        // Arquivos não relacionados que devem ser ignorados
        std::fs::write(thumb_dir.join("notas.txt"), "ignorar").unwrap();
        std::fs::write(creator.join("solto.jpg"), vec![0u8; 10]).unwrap();
        std::fs::write(thumb_dir.join("thumbnail_abc.jpg"), vec![0u8; 10]).unwrap();

        let scan = scan_episode_files(video.to_str().unwrap()).unwrap();
        assert!(scan.transcript_path.as_deref().unwrap().ends_with("transcricao.txt"));
        assert!(scan.seo_path.as_deref().unwrap().ends_with("seo.txt"));
        assert!(scan.youtube_path.as_deref().unwrap().ends_with("youtube.json"));

        let indices: Vec<u32> = scan.thumbnails.iter().map(|t| t.index).collect();
        assert_eq!(indices, vec![3, 1]);
        assert_eq!(scan.thumbnails[0].size_bytes, 250);

        let frame_names: Vec<&str> = scan.reference_frames.iter().map(|f| f.name.as_str()).collect();
        assert!(frame_names.contains(&"frame_00117290.jpg"));
        assert!(frame_names.contains(&"screenshot_obs.png"));
        assert!(frame_names.contains(&"thumbnail_abc.jpg"));
        assert_eq!(frame_names.len(), 3);

        let extracted = scan
            .reference_frames
            .iter()
            .find(|f| f.name == "frame_00117290.jpg")
            .unwrap();
        assert!((extracted.timestamp_sec.unwrap() - 1172.90).abs() < 0.001);

        let manual = scan
            .reference_frames
            .iter()
            .find(|f| f.name == "screenshot_obs.png")
            .unwrap();
        assert!(manual.timestamp_sec.is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn import_and_delete_reference_image_safety() {
        let tmp = std::env::temp_dir().join(format!("cc_import_test_{}", uuid::Uuid::new_v4()));
        let outside = tmp.join("externo");
        std::fs::create_dir_all(&outside).unwrap();
        let video = tmp.join("ep1.mkv");
        let video_str = video.to_str().unwrap();

        // 1. Cópia normal
        let src1 = outside.join("boss.png");
        std::fs::write(&src1, b"img1").unwrap();
        let imp1 = import_reference_image(video_str, src1.to_str().unwrap()).unwrap();
        assert_eq!(imp1.file_name().unwrap().to_str().unwrap(), "boss.png");
        assert!(imp1.is_file());

        // 2. Colisão de nome -> sufixo _2
        let imp2 = import_reference_image(video_str, src1.to_str().unwrap()).unwrap();
        assert_eq!(imp2.file_name().unwrap().to_str().unwrap(), "boss_2.png");

        // 3. No-op quando já está dentro de .creator/thumbnail
        let imp_same = import_reference_image(video_str, imp1.to_str().unwrap()).unwrap();
        assert_eq!(imp_same.canonicalize().unwrap(), imp1.canonicalize().unwrap());

        // 4. Prefixo thumbnail_ recebe print_ para não conflitar com geradas
        let src_thumb = outside.join("thumbnail_1.png");
        std::fs::write(&src_thumb, b"img2").unwrap();
        let imp_thumb = import_reference_image(video_str, src_thumb.to_str().unwrap()).unwrap();
        assert_eq!(imp_thumb.file_name().unwrap().to_str().unwrap(), "print_thumbnail_1.png");

        // 5. Excluir dentro da pasta funciona
        delete_thumbnail_file(video_str, imp2.to_str().unwrap()).unwrap();
        assert!(!imp2.exists());

        // 6. Excluir fora da pasta é rejeitado
        let err = delete_thumbnail_file(video_str, src1.to_str().unwrap()).unwrap_err();
        assert!(err.contains(".creator/thumbnail"));
        assert!(src1.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn media_file_locks_allow_concurrent_readers() {
        let locks = MediaFileLocks::default();
        let path = r"C:\tmp\shared_video.mkv";
        let g1 = locks.acquire_read(path);
        let g2 = locks.acquire_read(&path.replace('\\', "/").to_uppercase());
        drop(g1);
        drop(g2);

        let (mutex, _) = &*locks.inner;
        assert!(mutex.lock().unwrap().is_empty());
    }

    #[test]
    fn media_file_locks_writer_waits_for_reader_and_notifies_once() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

        let locks = MediaFileLocks::default();
        let path = r"C:\tmp\wait_video.mkv";
        let read_guard = locks.acquire_read(path);

        let waiting_calls = Arc::new(AtomicUsize::new(0));
        let acquired = Arc::new(AtomicBool::new(false));

        let locks_w = locks.clone();
        let waiting_w = waiting_calls.clone();
        let acquired_w = acquired.clone();

        let handle = std::thread::spawn(move || {
            let _wg = locks_w
                .acquire_write(
                    path,
                    Some(|| {
                        waiting_w.fetch_add(1, Ordering::SeqCst);
                    }),
                    || false,
                    "cancelled",
                )
                .expect("write lock should acquire after reader drops");
            acquired_w.store(true, Ordering::SeqCst);
        });

        let start = std::time::Instant::now();
        while waiting_calls.load(Ordering::SeqCst) == 0
            && start.elapsed() < Duration::from_secs(2)
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(waiting_calls.load(Ordering::SeqCst), 1);
        std::thread::sleep(Duration::from_millis(120));
        assert!(
            !acquired.load(Ordering::SeqCst),
            "writer must not acquire while reader is held"
        );
        assert_eq!(waiting_calls.load(Ordering::SeqCst), 1);

        drop(read_guard);
        handle.join().unwrap();
        assert!(acquired.load(Ordering::SeqCst));

        let (mutex, _) = &*locks.inner;
        assert!(mutex.lock().unwrap().is_empty());
    }

    #[test]
    fn media_file_locks_writer_cancels_cleanly_while_waiting() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let locks = MediaFileLocks::default();
        let path = r"C:\tmp\cancel_video.mkv";
        let read_guard = locks.acquire_read(path);
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let notified = Arc::new(AtomicBool::new(false));

        let locks_w = locks.clone();
        let cancel_w = cancel_flag.clone();
        let notified_w = notified.clone();

        let handle = std::thread::spawn(move || {
            locks_w.acquire_write(
                path,
                Some(|| {
                    notified_w.store(true, Ordering::SeqCst);
                }),
                || cancel_w.load(Ordering::SeqCst),
                "cancelled_msg",
            )
        });

        let start = std::time::Instant::now();
        while !notified.load(Ordering::SeqCst) && start.elapsed() < Duration::from_secs(2) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(notified.load(Ordering::SeqCst));
        cancel_flag.store(true, Ordering::SeqCst);

        let err = handle.join().unwrap().err().expect("should return cancel error");
        assert_eq!(err, "cancelled_msg");

        // writer_active must have been cleared so another reader can enter immediately
        let read_guard_2 = locks.acquire_read(path);
        drop(read_guard_2);
        drop(read_guard);

        let (mutex, _) = &*locks.inner;
        assert!(mutex.lock().unwrap().is_empty());
    }
}
