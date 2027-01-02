use crate::media::{no_window_command, probe_media, system32_command, MediaFileLocks};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter};

pub const CANCELLED_MSG: &str = "Masterização cancelada pelo usuário.";

#[cfg(target_os = "windows")]
fn available_disk_space(dir: &Path) -> Result<u64, String> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }

    let wide: Vec<u16> = dir
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free_avail: u64 = 0;
    let mut total_bytes: u64 = 0;
    let mut total_free: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_avail,
            &mut total_bytes,
            &mut total_free,
        )
    };
    if ok == 0 {
        return Err(format!(
            "Não foi possível verificar o espaço livre em disco para {}.",
            dir.display()
        ));
    }
    Ok(free_avail)
}

#[cfg(not(target_os = "windows"))]
fn available_disk_space(_dir: &Path) -> Result<u64, String> {
    Ok(u64::MAX)
}

fn format_bytes(bytes: u64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    if bytes as f64 >= GB {
        format!("{:.2} GB", bytes as f64 / GB)
    } else {
        format!("{:.0} MB", bytes as f64 / MB)
    }
}

fn drive_label(path: &Path) -> String {
    let s = path.to_string_lossy();
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        return format!("{}:", (bytes[0] as char).to_ascii_uppercase());
    }
    s.to_string()
}

fn validate_space_against(
    video_dir: &Path,
    temp_dir: &Path,
    input_size_bytes: u64,
    total_duration_sec: f64,
    video_avail: u64,
    temp_avail: u64,
) -> Result<(), String> {
    const MIB: u64 = 1024 * 1024;
    let video_needed = ((input_size_bytes as f64) * 1.05).ceil() as u64 + 200 * MIB;
    let temp_needed = ((total_duration_sec.max(0.0) * 200_000.0).ceil() as u64) + 150 * MIB;

    let video_drive = drive_label(video_dir);
    let temp_drive = drive_label(temp_dir);

    if video_drive == temp_drive {
        let total_needed = video_needed.saturating_add(temp_needed);
        if video_avail < total_needed {
            return Err(format!(
                "Espaço em disco insuficiente no disco {video_drive} para masterizar com segurança. Necessário: {} · Disponível: {}. Libere espaço antes de continuar.",
                format_bytes(total_needed),
                format_bytes(video_avail)
            ));
        }
    } else {
        if video_avail < video_needed {
            return Err(format!(
                "Espaço em disco insuficiente no disco {video_drive} (pasta do vídeo). Necessário: {} · Disponível: {}. Libere espaço antes de continuar.",
                format_bytes(video_needed),
                format_bytes(video_avail)
            ));
        }
        if temp_avail < temp_needed {
            return Err(format!(
                "Espaço em disco insuficiente no disco {temp_drive} (pasta temporária). Necessário: {} · Disponível: {}. Libere espaço antes de continuar.",
                format_bytes(temp_needed),
                format_bytes(temp_avail)
            ));
        }
    }
    Ok(())
}

fn ensure_enough_disk_space(
    video_dir: &Path,
    temp_dir: &Path,
    input_size_bytes: u64,
    total_duration_sec: f64,
) -> Result<(), String> {
    let video_avail = available_disk_space(video_dir)?;
    let temp_avail = available_disk_space(temp_dir)?;
    validate_space_against(
        video_dir,
        temp_dir,
        input_size_bytes,
        total_duration_sec,
        video_avail,
        temp_avail,
    )
}

#[derive(Default, Clone)]
pub struct AudioMasterState {
    pub active_pids: Arc<Mutex<Vec<u32>>>,
    pub cancelled: Arc<AtomicBool>,
}

impl AudioMasterState {
    pub fn reset(&self) {
        self.cancelled.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = self.active_pids.lock() {
            guard.clear();
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn register_pid(&self, pid: u32) {
        if let Ok(mut guard) = self.active_pids.lock() {
            guard.push(pid);
        }
    }

    pub fn unregister_pid(&self, pid: u32) {
        if let Ok(mut guard) = self.active_pids.lock() {
            guard.retain(|&p| p != pid);
        }
    }

    pub fn cancel(&self) -> Result<(), String> {
        self.cancelled.store(true, Ordering::SeqCst);
        let pids: Vec<u32> = {
            let mut guard = self.active_pids.lock().map_err(|_| "Lock falhou")?;
            std::mem::take(&mut *guard)
        };
        #[cfg(target_os = "windows")]
        for pid in pids {
            let _ = system32_command("taskkill.exe")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output();
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioPreset {
    pub highpass_hz: f32,
    pub noise_reduction_db: f32,
    pub mud_cut_db: f32,      // 280 Hz (tira som de caixa/abafado)
    pub presence_db: f32,     // 3200 Hz (clareza de fala)
    pub treble_db: f32,       // 8000 Hz (brilho/ar)
    pub voice_lufs: f32,      // alvo YouTube (-14)
    pub game_lufs: f32,       // fundo do jogo (-22)
}

impl Default for AudioPreset {
    fn default() -> Self {
        Self {
            highpass_hz: 90.0,
            noise_reduction_db: 6.0,
            mud_cut_db: -3.0,
            presence_db: 2.5,
            treble_db: 2.5,
            voice_lufs: -14.0,
            game_lufs: -22.0,
        }
    }
}

pub fn build_voice_pre_chain(preset: &AudioPreset) -> String {
    let mut filters = vec![format!("highpass=f={:.0}", preset.highpass_hz.clamp(40.0, 180.0))];
    if preset.noise_reduction_db > 0.1 {
        filters.push(format!(
            "afftdn=nr={:.1}:nf=-50:tn=1",
            preset.noise_reduction_db.clamp(0.5, 20.0)
        ));
    }
    if preset.mud_cut_db.abs() > 0.05 {
        filters.push(format!(
            "equalizer=f=280:t=q:w=1.2:g={:.1}",
            preset.mud_cut_db.clamp(-8.0, 6.0)
        ));
    }
    if preset.presence_db.abs() > 0.05 {
        filters.push(format!(
            "equalizer=f=3200:t=q:w=1.2:g={:.1}",
            preset.presence_db.clamp(-6.0, 8.0)
        ));
    }
    if preset.treble_db.abs() > 0.05 {
        filters.push(format!(
            "treble=g={:.1}:f=8000",
            preset.treble_db.clamp(-6.0, 8.0)
        ));
    }
    filters.push("acompressor=threshold=-18dB:ratio=2.5:attack=15:release=150:makeup=1".to_string());
    filters.join(",")
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoudnormStats {
    pub input_i: String,
    pub input_tp: String,
    pub input_lra: String,
    pub input_thresh: String,
    pub target_offset: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AudioMasterRequest {
    pub media_path: String,
    pub game_track: u32,
    pub mic_track: u32,
    #[serde(default)]
    pub preset: AudioPreset,
}

#[derive(Debug, Clone, Serialize)]
pub struct AudioMasterResult {
    pub output_path: String,
    pub mic_measured_lufs: String,
    pub game_measured_lufs: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AudioPreviewPair {
    pub original_path: String,
    pub mastered_path: String,
}

/// Extrai o bloco JSON emitido pelo filtro `loudnorm=print_format=json` no stderr do FFmpeg.
pub fn parse_loudnorm_json(stderr: &str) -> Result<LoudnormStats, String> {
    let start = stderr
        .rfind('{')
        .ok_or_else(|| "Bloco JSON do loudnorm não encontrado na saída do FFmpeg.".to_string())?;
    let end = stderr[start..]
        .find('}')
        .map(|i| start + i)
        .ok_or_else(|| "Bloco JSON do loudnorm incompleto na saída do FFmpeg.".to_string())?;
    let json_slice = &stderr[start..=end];
    serde_json::from_str::<LoudnormStats>(json_slice)
        .map_err(|e| format!("Falha ao interpretar métricas loudnorm: {e}"))
}

fn parse_loudnorm_metric(raw: &str, field: &str) -> Result<Option<f64>, String> {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("-inf")
        || trimmed.eq_ignore_ascii_case("inf")
        || trimmed.eq_ignore_ascii_case("+inf")
    {
        return Ok(None);
    }
    let val = trimmed
        .parse::<f64>()
        .map_err(|_| format!("Métrica loudnorm inválida em '{field}': {trimmed}"))?;
    if !val.is_finite() {
        return Err(format!("Métrica loudnorm não finita em '{field}': {trimmed}"));
    }
    Ok(Some(val))
}

fn build_loudnorm_pass2(
    target_i: f32,
    target_tp: f32,
    target_lra: f32,
    stats: &LoudnormStats,
) -> Result<String, String> {
    let input_i = parse_loudnorm_metric(&stats.input_i, "input_i")?;
    let input_tp = parse_loudnorm_metric(&stats.input_tp, "input_tp")?;
    let input_lra = parse_loudnorm_metric(&stats.input_lra, "input_lra")?;
    let input_thresh = parse_loudnorm_metric(&stats.input_thresh, "input_thresh")?;
    let target_offset = parse_loudnorm_metric(&stats.target_offset, "target_offset")?;

    // Se a faixa for silêncio absoluto (-inf), cai no modo dinâmico seguro sem measured_*
    let (Some(i), Some(tp), Some(lra), Some(thresh), Some(offset)) =
        (input_i, input_tp, input_lra, input_thresh, target_offset)
    else {
        return Ok(format!("loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}"));
    };

    Ok(format!(
        "loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:measured_I={i:.2}:measured_TP={tp:.2}:measured_LRA={lra:.2}:measured_thresh={thresh:.2}:offset={offset:.2}:linear=true"
    ))
}

fn format_eta(seconds: f64) -> String {
    let total = seconds.max(0.0).round() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

/// Executa um comando FFmpeg com `-progress pipe:1`, chamando `on_ratio(0.0..=1.0)` em tempo real.
fn run_ffmpeg_with_ratio_cb<F>(
    args: &[String],
    total_duration: f64,
    state: Option<&AudioMasterState>,
    mut on_ratio: F,
) -> Result<(bool, String), String>
where
    F: FnMut(f64),
{
    if state.map(|s| s.is_cancelled()).unwrap_or(false) {
        return Err(CANCELLED_MSG.to_string());
    }

    let mut full_args = vec!["-progress".to_string(), "pipe:1".to_string(), "-nostats".to_string()];
    full_args.extend_from_slice(args);

    let mut child = no_window_command("ffmpeg")
        .args(&full_args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Erro executando FFmpeg: {e}"))?;

    let pid = child.id();
    if let Some(st) = state {
        st.register_pid(pid);
        if st.is_cancelled() {
            let _ = st.cancel();
        }
    }

    let stderr_handle = child.stderr.take().map(|mut err_pipe| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = err_pipe.read_to_string(&mut buf);
            buf
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().flatten() {
            if let Some(us_str) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = us_str.trim().parse::<i64>() {
                    if us > 0 && total_duration > 0.0 {
                        let cur_sec = us as f64 / 1_000_000.0;
                        let ratio = (cur_sec / total_duration).clamp(0.0, 1.0);
                        on_ratio(ratio);
                    }
                }
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Erro aguardando FFmpeg: {e}"))?;
    if let Some(st) = state {
        st.unregister_pid(pid);
    }
    let stderr_text = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if state.map(|s| s.is_cancelled()).unwrap_or(false) {
        return Err(CANCELLED_MSG.to_string());
    }

    Ok((status.success(), stderr_text))
}

/// Executa um comando FFmpeg com `-progress pipe:1`, emitindo progresso real e ETA, retornando stderr completo.
fn run_ffmpeg_with_progress(
    args: &[String],
    total_duration: f64,
    step_start_progress: f32,
    step_span_progress: f32,
    step_label: &str,
    app: Option<&AppHandle>,
    state: Option<&AudioMasterState>,
) -> Result<(bool, String), String> {
    let started = Instant::now();
    run_ffmpeg_with_ratio_cb(args, total_duration, state, |ratio| {
        let overall = step_start_progress + (ratio as f32) * step_span_progress;
        let pct = (ratio * 100.0).round() as u32;
        let eta_part = if ratio > 0.02 && ratio < 0.995 {
            let elapsed = started.elapsed().as_secs_f64();
            let rem = (elapsed / ratio) * (1.0 - ratio);
            format!(" · Falta ~{} nesta etapa", format_eta(rem))
        } else {
            String::new()
        };
        if let Some(handle) = app {
            let _ = handle.emit(
                "audio-master-event",
                serde_json::json!({
                    "progress": overall,
                    "message": format!("{step_label} ({pct}%){eta_part}")
                }),
            );
        }
    })
}

/// Trata a faixa do microfone (highpass + afftdn + EQ + compressor) UMA ÚNICA VEZ,
/// salvando em FLAC sem perda (compression_level 0) enquanto mede o loudnorm (1º passo) simultaneamente.
fn treat_and_measure_mic<F>(
    media_path: &str,
    mic_track: u32,
    voice_chain: &str,
    target_i: f32,
    temp_mic_flac: &Path,
    total_duration: f64,
    state: Option<&AudioMasterState>,
    on_ratio: F,
) -> Result<LoudnormStats, String>
where
    F: FnMut(f64),
{
    let mic_idx = mic_track.saturating_sub(1);
    let filter = format!(
        "[0:a:{mic_idx}]{voice_chain},asplit=2[v_out][v_meas];\
         [v_meas]loudnorm=I={target_i}:TP=-1:LRA=11:print_format=json[v_null]"
    );

    let args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-i".to_string(),
        media_path.to_string(),
        "-vn".to_string(),
        "-sn".to_string(),
        "-dn".to_string(),
        "-filter_complex".to_string(),
        filter,
        "-map".to_string(),
        "[v_out]".to_string(),
        "-c:a".to_string(),
        "flac".to_string(),
        "-compression_level".to_string(),
        "0".to_string(),
        temp_mic_flac.to_string_lossy().to_string(),
        "-map".to_string(),
        "[v_null]".to_string(),
        "-f".to_string(),
        "null".to_string(),
        "-".to_string(),
    ];

    let (ok, stderr) = run_ffmpeg_with_ratio_cb(&args, total_duration, state, on_ratio)?;
    if !ok || !temp_mic_flac.is_file() {
        return Err(format!("FFmpeg falhou tratando/analisando microfone: {}", stderr.trim()));
    }
    parse_loudnorm_json(&stderr)
}

fn measure_game_loudness<F>(
    media_path: &str,
    game_track: u32,
    target_i: f32,
    total_duration: f64,
    state: Option<&AudioMasterState>,
    on_ratio: F,
) -> Result<LoudnormStats, String>
where
    F: FnMut(f64),
{
    let map_arg = format!("0:a:{}", game_track.saturating_sub(1));
    let af = format!("loudnorm=I={target_i}:TP=-2:LRA=14:print_format=json");

    let args = vec![
        "-hide_banner".to_string(),
        "-i".to_string(),
        media_path.to_string(),
        "-map".to_string(),
        map_arg,
        "-vn".to_string(),
        "-sn".to_string(),
        "-dn".to_string(),
        "-af".to_string(),
        af,
        "-f".to_string(),
        "null".to_string(),
        "-".to_string(),
    ];

    let (ok, stderr) = run_ffmpeg_with_ratio_cb(&args, total_duration, state, on_ratio)?;
    if !ok {
        return Err(format!("FFmpeg falhou na análise da faixa do jogo ({game_track}): {}", stderr.trim()));
    }
    parse_loudnorm_json(&stderr)
}

/// Monta o filtergraph da etapa final usando a voz JÁ TRATADA (input 1 = temp_mic.flac),
/// evitando reprocessar `afftdn` + EQ + compressor pela segunda vez.
fn build_final_filter_complex(
    game_track: Option<u32>,
    mic_stats: &LoudnormStats,
    game_stats: Option<&LoudnormStats>,
    preset: &AudioPreset,
) -> Result<String, String> {
    let mic_ln = build_loudnorm_pass2(preset.voice_lufs, -1.0, 11.0, mic_stats)?;

    if let (Some(g_track), Some(g_stats)) = (game_track, game_stats) {
        let game_idx = g_track.saturating_sub(1);
        let game_ln = build_loudnorm_pass2(preset.game_lufs, -2.0, 14.0, g_stats)?;
        Ok(format!(
            "[1:a:0]{mic_ln},aformat=sample_rates=48000:channel_layouts=stereo,asplit=2[mic_mix][mic_sc];\
             [0:a:{game_idx}]{game_ln},aformat=sample_rates=48000:channel_layouts=stereo[game_norm];\
             [game_norm][mic_sc]sidechaincompress=threshold=0.04:ratio=3:attack=25:release=300[game_ducked];\
             [game_ducked][mic_mix]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[final_a]"
        ))
    } else {
        Ok(format!(
            "[1:a:0]{mic_ln},aformat=sample_rates=48000:channel_layouts=stereo,alimiter=limit=0.95[final_a]"
        ))
    }
}

pub fn run_audio_master(
    app: Option<&AppHandle>,
    state: Option<&AudioMasterState>,
    media_locks: Option<&MediaFileLocks>,
    req: &AudioMasterRequest,
) -> Result<AudioMasterResult, String> {
    if let Some(st) = state {
        st.reset();
    }
    let in_path = Path::new(&req.media_path);
    if !in_path.is_file() {
        return Err(format!("Arquivo de vídeo não encontrado: {}", req.media_path));
    }
    if req.mic_track == 0 {
        return Err("Número da faixa do microfone inválido.".into());
    }

    let emit = |progress: f32, message: &str| {
        if let Some(handle) = app {
            let _ = handle.emit(
                "audio-master-event",
                serde_json::json!({ "progress": progress, "message": message }),
            );
        }
    };

    let use_game_track = req.game_track > 0 && req.game_track != req.mic_track;
    let voice_chain = build_voice_pre_chain(&req.preset);
    let total_duration = probe_media(&req.media_path).map(|m| m.duration).unwrap_or(0.0);

    let video_dir = in_path
        .parent()
        .ok_or_else(|| "Pasta do vídeo inválida.".to_string())?;
    let input_size_bytes = std::fs::metadata(in_path)
        .map(|m| m.len())
        .unwrap_or(0);
    let sys_temp_dir = std::env::temp_dir();
    ensure_enough_disk_space(video_dir, &sys_temp_dir, input_size_bytes, total_duration)?;

    let temp_mic_flac = sys_temp_dir.join(format!(
        "creator_console_mic_{}.flac",
        uuid::Uuid::new_v4()
    ));

    // Etapa 1/2: Trata + analisa microfone E analisa jogo em PARALELO
    let step1_label = if use_game_track {
        "Etapa 1/2: Tratando voz e analisando jogo em paralelo"
    } else {
        "Etapa 1/2: Tratando e analisando voz"
    };
    emit(0.0, &format!("{step1_label}..."));

    let step1_started = Instant::now();
    let mic_permille = AtomicU32::new(0);
    let game_permille = AtomicU32::new(if use_game_track { 0 } else { 1000 });
    let emit_step1 = || {
        let m = mic_permille.load(Ordering::Relaxed) as f64 / 1000.0;
        let g = game_permille.load(Ordering::Relaxed) as f64 / 1000.0;
        let combined = if use_game_track { (m + g) / 2.0 } else { m };
        let overall = (combined as f32) * 0.55;
        let pct = (combined * 100.0).round() as u32;
        let eta_part = if combined > 0.02 && combined < 0.995 {
            let elapsed = step1_started.elapsed().as_secs_f64();
            let rem = (elapsed / combined) * (1.0 - combined);
            format!(" · Falta ~{} nesta etapa", format_eta(rem))
        } else {
            String::new()
        };
        emit(overall, &format!("{step1_label} ({pct}%){eta_part}"));
    };

    let (mic_res, game_res): (Result<LoudnormStats, String>, Option<Result<LoudnormStats, String>>) =
        std::thread::scope(|s| {
            let mic_handle = s.spawn(|| {
                let res = treat_and_measure_mic(
                    &req.media_path,
                    req.mic_track,
                    &voice_chain,
                    req.preset.voice_lufs,
                    &temp_mic_flac,
                    total_duration,
                    state,
                    |r| {
                        mic_permille.store((r * 1000.0).round() as u32, Ordering::Relaxed);
                        emit_step1();
                    },
                );
                mic_permille.store(1000, Ordering::Relaxed);
                emit_step1();
                res
            });

            let game_handle = if use_game_track {
                Some(s.spawn(|| {
                    let res = measure_game_loudness(
                        &req.media_path,
                        req.game_track,
                        req.preset.game_lufs,
                        total_duration,
                        state,
                        |r| {
                            game_permille.store((r * 1000.0).round() as u32, Ordering::Relaxed);
                            emit_step1();
                        },
                    );
                    game_permille.store(1000, Ordering::Relaxed);
                    emit_step1();
                    res
                }))
            } else {
                None
            };

            let m = mic_handle
                .join()
                .unwrap_or_else(|_| Err("Thread de análise do microfone falhou.".into()));
            let g = game_handle.map(|h| {
                h.join()
                    .unwrap_or_else(|_| Err("Thread de análise do jogo falhou.".into()))
            });
            (m, g)
        });

    let mic_stats = match mic_res {
        Ok(stats) => stats,
        Err(e) => {
            let _ = std::fs::remove_file(&temp_mic_flac);
            return Err(e);
        }
    };
    let game_stats = match game_res {
        Some(Ok(stats)) => Some(stats),
        Some(Err(e)) => {
            let _ = std::fs::remove_file(&temp_mic_flac);
            return Err(e);
        }
        None => None,
    };

    // Etapa 2/2: Normalização 2º passo + sidechain + atualização do vídeo (sem re-rodar afftdn/EQ!)
    let step2_label = "Etapa 2/2: Mixando LUFS e atualizando vídeo";
    emit(0.55, &format!("{step2_label}..."));

    let filter_complex = match build_final_filter_complex(
        if use_game_track { Some(req.game_track) } else { None },
        &mic_stats,
        game_stats.as_ref(),
        &req.preset,
    ) {
        Ok(fc) => fc,
        Err(e) => {
            let _ = std::fs::remove_file(&temp_mic_flac);
            return Err(e);
        }
    };

    let parent = in_path
        .parent()
        .ok_or_else(|| "Pasta do vídeo inválida.".to_string())?;
    let stem = in_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("video");
    let ext = in_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mkv");

    let temp_out = parent.join(format!("{stem}_mastering_tmp_{}.{ext}", uuid::Uuid::new_v4()));
    let backup_old = parent.join(format!("{stem}_backup_tmp_{}.{ext}", uuid::Uuid::new_v4()));

    let mut args = vec![
        "-y".to_string(),
        "-v".to_string(),
        "error".to_string(),
        "-i".to_string(),
        req.media_path.clone(),
        "-i".to_string(),
        temp_mic_flac.to_string_lossy().to_string(),
        "-filter_complex_threads".to_string(),
        "0".to_string(),
        "-filter_complex".to_string(),
        filter_complex,
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        "[final_a]".to_string(),
    ];

    // Mantém Faixa 2 (Jogo) e Faixa 3 (Microfone) originais sem recodificar para futuras edições/transcrições
    if use_game_track {
        args.push("-map".to_string());
        args.push(format!("0:a:{}", req.game_track.saturating_sub(1)));
        args.push("-map".to_string());
        args.push(format!("0:a:{}", req.mic_track.saturating_sub(1)));
    }

    args.extend([
        "-c:v".to_string(),
        "copy".to_string(),
        "-c:a:0".to_string(),
        "aac".to_string(),
        "-b:a:0".to_string(),
        "320k".to_string(),
        "-metadata:s:a:0".to_string(),
        "title=Final Master (-14 LUFS)".to_string(),
        "-disposition:a:0".to_string(),
        "default".to_string(),
    ]);

    if use_game_track {
        args.extend([
            "-c:a:1".to_string(),
            "copy".to_string(),
            "-c:a:2".to_string(),
            "copy".to_string(),
            "-disposition:a:1".to_string(),
            "0".to_string(),
            "-disposition:a:2".to_string(),
            "0".to_string(),
        ]);
    }

    if ext.eq_ignore_ascii_case("mp4") {
        args.push("-movflags".to_string());
        args.push("+faststart".to_string());
    }

    args.push(temp_out.to_string_lossy().to_string());

    let run_res = run_ffmpeg_with_progress(
        &args,
        total_duration,
        0.55,
        0.45,
        step2_label,
        app,
        state,
    );

    let _ = std::fs::remove_file(&temp_mic_flac);

    let (ok, stderr) = match run_res {
        Ok(pair) => pair,
        Err(err) => {
            let _ = std::fs::remove_file(&temp_out);
            return Err(err);
        }
    };

    if !ok || !temp_out.is_file() {
        let _ = std::fs::remove_file(&temp_out);
        return Err(format!("FFmpeg falhou ao gerar vídeo final: {}", stderr.trim()));
    }

    let _write_guard = if let Some(locks) = media_locks {
        match locks.acquire_write(
            &req.media_path,
            Some(|| {
                emit(
                    0.99,
                    "Aguardando término da extração de áudio para atualizar o vídeo...",
                );
            }),
            || state.map(|s| s.is_cancelled()).unwrap_or(false),
            CANCELLED_MSG,
        ) {
            Ok(g) => Some(g),
            Err(err) => {
                let _ = std::fs::remove_file(&temp_out);
                return Err(err);
            }
        }
    } else {
        None
    };

    // Troca atômica e segura: move original para backup, move novo para original, apaga backup
    if let Err(e) = std::fs::rename(in_path, &backup_old) {
        let _ = std::fs::remove_file(&temp_out);
        return Err(format!(
            "Não foi possível substituir o vídeo original (feche players que estejam usando o arquivo): {e}"
        ));
    }

    if let Err(e) = std::fs::rename(&temp_out, in_path) {
        let _ = std::fs::rename(&backup_old, in_path);
        let _ = std::fs::remove_file(&temp_out);
        return Err(format!("Falha ao finalizar substituição do vídeo: {e}"));
    }

    let _ = std::fs::remove_file(&backup_old);
    drop(_write_guard);

    emit(1.0, "Vídeo atualizado! Faixa 1 agora contém o áudio masterizado (-14 LUFS).");

    Ok(AudioMasterResult {
        output_path: req.media_path.clone(),
        mic_measured_lufs: mic_stats.input_i,
        game_measured_lufs: game_stats.map(|g| g.input_i),
    })
}

/// Gera dois clipes MP3 de 15s (Original vs Masterizado) a partir de `start_sec` para comparação rápida.
pub fn prepare_master_preview(
    media_path: &str,
    game_track: u32,
    mic_track: u32,
    start_sec: f64,
    preset: &AudioPreset,
) -> Result<AudioPreviewPair, String> {
    let temp_dir = std::env::temp_dir().join("creator_console_master_preview");
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("Erro criando pasta temp: {e}"))?;
    let id = uuid::Uuid::new_v4();
    let orig_path: PathBuf = temp_dir.join(format!("orig_{id}.mp3"));
    let mast_path: PathBuf = temp_dir.join(format!("mast_{id}.mp3"));

    let start_str = format!("{:.2}", start_sec.max(0.0));
    let use_game = game_track > 0 && game_track != mic_track;
    let mic_idx = mic_track.saturating_sub(1);

    // Original: faixa 1 (mix original do OBS) se existir, senão a própria faixa do microfone
    let orig_out = no_window_command("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-ss",
            &start_str,
            "-t",
            "15",
            "-i",
            media_path,
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "2",
            "-ar",
            "48000",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "192k",
            orig_path.to_str().ok_or("Caminho temp inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro gerando prévia original: {e}"))?;

    if !orig_out.status.success() {
        let err = String::from_utf8_lossy(&orig_out.stderr);
        return Err(format!("Falha na prévia original: {}", err.trim()));
    }

    // Masterizado: aplica a mesma cadeia em 15s (loudnorm 1-pass rápido para prévia instantânea)
    let voice_chain = build_voice_pre_chain(preset);
    let voice_i = preset.voice_lufs;
    let game_i = preset.game_lufs;
    let filter_complex = if use_game {
        let game_idx = game_track.saturating_sub(1);
        format!(
            "[0:a:{mic_idx}]{voice_chain},loudnorm=I={voice_i}:TP=-1.0:LRA=11,aformat=sample_rates=48000:channel_layouts=stereo,asplit=2[mic_mix][mic_sc];\
             [0:a:{game_idx}]loudnorm=I={game_i}:TP=-2.0:LRA=14,aformat=sample_rates=48000:channel_layouts=stereo[game_norm];\
             [game_norm][mic_sc]sidechaincompress=threshold=0.04:ratio=3:attack=25:release=300[game_ducked];\
             [game_ducked][mic_mix]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[final_a]"
        )
    } else {
        format!(
            "[0:a:{mic_idx}]{voice_chain},loudnorm=I={voice_i}:TP=-1.0:LRA=11,aformat=sample_rates=48000:channel_layouts=stereo,alimiter=limit=0.95[final_a]"
        )
    };

    let mast_out = no_window_command("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-ss",
            &start_str,
            "-t",
            "15",
            "-i",
            media_path,
            "-filter_complex",
            &filter_complex,
            "-map",
            "[final_a]",
            "-vn",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "192k",
            mast_path.to_str().ok_or("Caminho temp inválido")?,
        ])
        .output()
        .map_err(|e| format!("Erro gerando prévia masterizada: {e}"))?;

    if !mast_out.status.success() {
        let err = String::from_utf8_lossy(&mast_out.stderr);
        return Err(format!("Falha na prévia masterizada: {}", err.trim()));
    }

    Ok(AudioPreviewPair {
        original_path: orig_path.to_string_lossy().to_string(),
        mastered_path: mast_path.to_string_lossy().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::probe_media;

    #[test]
    fn parses_loudnorm_json_block_from_stderr() {
        let sample = r#"
[Parsed_loudnorm_6 @ 000001]
{
	"input_i" : "-24.50",
	"input_tp" : "-3.10",
	"input_lra" : "6.40",
	"input_thresh" : "-35.20",
	"output_i" : "-14.00",
	"output_tp" : "-1.00",
	"output_lra" : "5.90",
	"output_thresh" : "-24.50",
	"normalization_type" : "dynamic",
	"target_offset" : "0.12"
}
"#;
        let stats = parse_loudnorm_json(sample).unwrap();
        assert_eq!(stats.input_i, "-24.50");
        assert_eq!(stats.target_offset, "0.12");
    }

    #[test]
    fn end_to_end_replaces_3_track_mkv_with_mastered_track1() {
        let tmp = std::env::temp_dir().join(format!("cc_master_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let src_mkv = tmp.join("source_3tracks.mkv");

        // Gera MKV sintético de 2s com 3 faixas (1=mix, 2=jogo, 3=mic)
        let gen = no_window_command("ffmpeg")
            .args([
                "-y", "-v", "error",
                "-f", "lavfi", "-i", "color=c=black:s=160x90:d=2",
                "-f", "lavfi", "-i", "sine=frequency=300:duration=2",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                "-f", "lavfi", "-i", "sine=frequency=660:duration=2",
                "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0", "-map", "3:a:0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                src_mkv.to_str().unwrap(),
            ])
            .output()
            .unwrap();
        assert!(gen.status.success());

        let res = run_audio_master(
            None,
            None,
            Some(&MediaFileLocks::default()),
            &AudioMasterRequest {
                media_path: src_mkv.to_string_lossy().to_string(),
                game_track: 2,
                mic_track: 3,
                preset: AudioPreset::default(),
            },
        )
        .unwrap();

        assert_eq!(res.output_path, src_mkv.to_string_lossy().to_string());
        assert!(src_mkv.is_file());
        let probed = probe_media(&res.output_path).unwrap();
        assert_eq!(probed.tracks.len(), 3, "Deve manter 3 faixas: 1=Master, 2=Jogo, 3=Mic");
        assert_eq!(
            probed.tracks[0].title.as_deref(),
            Some("Final Master (-14 LUFS)")
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn build_loudnorm_pass2_validates_numeric_metrics_and_handles_inf() {
        let valid = LoudnormStats {
            input_i: "-24.50".into(),
            input_tp: "-3.10".into(),
            input_lra: "6.40".into(),
            input_thresh: "-35.20".into(),
            target_offset: "0.12".into(),
        };
        let pass2 = build_loudnorm_pass2(-14.0, -1.0, 11.0, &valid).unwrap();
        assert!(pass2.contains("measured_I=-24.50"));
        assert!(pass2.contains("offset=0.12:linear=true"));

        let silent = LoudnormStats {
            input_i: "-inf".into(),
            input_tp: "-inf".into(),
            input_lra: "0.00".into(),
            input_thresh: "-inf".into(),
            target_offset: "0.00".into(),
        };
        let dynamic = build_loudnorm_pass2(-14.0, -1.0, 11.0, &silent).unwrap();
        assert_eq!(dynamic, "loudnorm=I=-14:TP=-1:LRA=11");

        let malicious = LoudnormStats {
            input_i: "-24.0,aeval=0".into(),
            input_tp: "-3.10".into(),
            input_lra: "6.40".into(),
            input_thresh: "-35.20".into(),
            target_offset: "0.12".into(),
        };
        assert!(build_loudnorm_pass2(-14.0, -1.0, 11.0, &malicious).is_err());

        let nan_stats = LoudnormStats {
            input_i: "NaN".into(),
            input_tp: "-3.10".into(),
            input_lra: "6.40".into(),
            input_thresh: "-35.20".into(),
            target_offset: "0.12".into(),
        };
        assert!(build_loudnorm_pass2(-14.0, -1.0, 11.0, &nan_stats).is_err());
    }

    #[test]
    fn disk_space_check_detects_insufficient_space() {
        let tmp = std::env::temp_dir();
        let avail = available_disk_space(&tmp).expect("deve consultar espaço livre no Windows");
        assert!(avail > 0);

        // Simula vídeo de 10 GB + 1h de duração no mesmo disco com apenas 5 GB livres -> deve bloquear
        let err = validate_space_against(
            Path::new(r"C:\videos"),
            Path::new(r"C:\temp"),
            10 * 1024 * 1024 * 1024,
            3600.0,
            5 * 1024 * 1024 * 1024,
            5 * 1024 * 1024 * 1024,
        )
        .unwrap_err();
        assert!(err.contains("Espaço em disco insuficiente"));
        assert!(err.contains("C:"));

        // Com 15 GB livres -> deve passar
        assert!(validate_space_against(
            Path::new(r"C:\videos"),
            Path::new(r"C:\temp"),
            10 * 1024 * 1024 * 1024,
            3600.0,
            15 * 1024 * 1024 * 1024,
            15 * 1024 * 1024 * 1024,
        )
        .is_ok());
    }
}
