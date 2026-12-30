use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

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

pub fn extract_wav_for_whisper(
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

pub fn media_file_stem(media_path: &str) -> String {
    Path::new(media_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("video")
        .to_string()
}

fn persistent_frames_dir(media_path: &str) -> Result<PathBuf, String> {
    let dir = episode_creator_dir(media_path)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta .creator: {e}"))?;
    Ok(dir)
}

fn frame_file_for_timestamp(creator_dir: &Path, stem: &str, timestamp_sec: f64) -> PathBuf {
    let ts_cs = (timestamp_sec.max(0.0) * 100.0).round() as u64;
    creator_dir.join(format!("{stem}_frame_{ts_cs:08}_thumbnail.jpg"))
}

pub fn extract_video_frame(media_path: &str, timestamp_sec: f64) -> Result<PathBuf, String> {
    let path = Path::new(media_path);
    if !path.is_file() {
        return Err(format!("Arquivo de vídeo não encontrado: {media_path}"));
    }

    let creator_dir = persistent_frames_dir(media_path)?;
    let stem = media_file_stem(media_path);
    let frame_path = frame_file_for_timestamp(&creator_dir, &stem, timestamp_sec);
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StripFrame {
    pub path: String,
    pub timestamp_sec: f64,
}

/// Extrai rapidamente uma tira (filmstrip) de frames HD (1280px) persistidos ao lado do vídeo,
/// reutilizando automaticamente frames já extraídos anteriormente.
pub fn extract_frame_strip(
    media_path: &str,
    center_sec: f64,
    half_window_sec: f64,
    fps: f64,
) -> Result<Vec<StripFrame>, String> {
    let path = Path::new(media_path);
    if !path.is_file() {
        return Err(format!("Arquivo de vídeo não encontrado: {media_path}"));
    }

    let half = half_window_sec.clamp(1.0, 15.0);
    let rate = fps.clamp(0.5, 4.0);
    let start_sec = ((center_sec - half).max(0.0) * 100.0).round() / 100.0;
    let duration_sec = half * 2.0;
    let step = 1.0 / rate;
    let expected_count = (duration_sec * rate).round() as usize;

    let frames_dir = persistent_frames_dir(media_path)?;
    let stem = media_file_stem(media_path);

    // Verifica se todos os frames esperados já estão persistidos em disco (cache hit instantâneo!)
    let expected_slots: Vec<(f64, PathBuf)> = (0..expected_count)
        .map(|idx| {
            let ts = ((start_sec + idx as f64 * step) * 100.0).round() / 100.0;
            let p = frame_file_for_timestamp(&frames_dir, &stem, ts);
            (ts, p)
        })
        .collect();

    if !expected_slots.is_empty() && expected_slots.iter().all(|(_, p)| p.is_file()) {
        return Ok(expected_slots
            .into_iter()
            .map(|(ts, p)| StripFrame {
                path: p.to_string_lossy().to_string(),
                timestamp_sec: ts,
            })
            .collect());
    }

    let temp_dir = std::env::temp_dir()
        .join("creator_console_strips")
        .join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Erro ao criar pasta temp de filmstrip: {e}"))?;

    let pattern = temp_dir.join("f_%03d.jpg");
    let start_str = format!("{:.2}", start_sec);
    let dur_str = format!("{:.2}", duration_sec);
    let vf = format!("fps={rate},scale=1280:-2");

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
            "0:v:0",
            "-an",
            "-sn",
            "-dn",
            "-vf",
            &vf,
            "-q:v",
            "2",
            pattern.to_str().ok_or("Caminho de filmstrip inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro ao extrair frames com FFmpeg: {e}"))?;

    if !output.status.success() {
        let _ = std::fs::remove_dir_all(&temp_dir);
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg falhou ao gerar filmstrip: {}", err.trim()));
    }

    let mut files: Vec<PathBuf> = std::fs::read_dir(&temp_dir)
        .map_err(|e| format!("Erro listando frames: {e}"))?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("jpg"))
        .collect();
    files.sort();

    let mut result = Vec::with_capacity(files.len());
    for (idx, src) in files.into_iter().enumerate() {
        let ts = ((start_sec + idx as f64 * step) * 100.0).round() / 100.0;
        let dest = frame_file_for_timestamp(&frames_dir, &stem, ts);
        if !dest.is_file() {
            if std::fs::rename(&src, &dest).is_err() {
                let _ = std::fs::copy(&src, &dest);
            }
        }
        result.push(StripFrame {
            path: dest.to_string_lossy().to_string(),
            timestamp_sec: ts,
        });
    }

    let _ = std::fs::remove_dir_all(&temp_dir);
    Ok(result)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoClipInfo {
    pub path: String,
    pub start_sec: f64,
    pub duration_sec: f64,
}

/// Extrai um trecho leve de vídeo (padrão -5s a +5s = 10s) otimizado para scrubbing suave no player HTML5.
pub fn extract_video_clip(
    media_path: &str,
    center_sec: f64,
    half_window_sec: f64,
) -> Result<VideoClipInfo, String> {
    let path = Path::new(media_path);
    if !path.is_file() {
        return Err(format!("Arquivo de vídeo não encontrado: {media_path}"));
    }

    let half = half_window_sec.clamp(2.0, 15.0);
    let start_sec = (center_sec - half).max(0.0);
    let duration_sec = half * 2.0;

    let temp_dir = std::env::temp_dir().join("creator_console_clips");
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("Erro ao criar pasta de clipes: {e}"))?;
    let clip_path = temp_dir.join(format!("clip_{}_{}.mp4", start_sec as u64, uuid::Uuid::new_v4()));

    let start_str = format!("{:.2}", start_sec);
    let dur_str = format!("{:.2}", duration_sec);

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
            "0:v:0",
            "-an",
            "-sn",
            "-dn",
            "-vf",
            "scale=480:-2,fps=15",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-crf",
            "32",
            "-g",
            "5",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            clip_path.to_str().ok_or("Caminho de clipe inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro ao extrair trecho de vídeo: {e}"))?;

    if !output.status.success() || !clip_path.is_file() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg falhou ao extrair clipe em {start_str}s: {}", err.trim()));
    }

    Ok(VideoClipInfo {
        path: clip_path.to_string_lossy().to_string(),
        start_sec,
        duration_sec,
    })
}
