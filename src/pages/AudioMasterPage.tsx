import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileAudio,
  FolderOpen,
  Headphones,
  Loader2,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Wand2,
} from "lucide-react";
import { api, formatTimestamp } from "../lib/tauri";
import type {
  AppSettings,
  AudioMasterResult,
  AudioPreset,
  AudioPreviewPair,
  MediaInfo,
} from "../types";

const DEFAULT_AUDIO_PRESET: AudioPreset = {
  highpass_hz: 90,
  noise_reduction_db: 6,
  mud_cut_db: -3,
  presence_db: 2.5,
  treble_db: 2.5,
  voice_lufs: -14,
  game_lufs: -22,
};

const AUDIO_PRESET_KEY = "creator_console_audio_preset";

interface Props {
  settings: AppSettings;
  mediaInfo: MediaInfo | null;
  audioResult: AudioMasterResult | null;
  onAudioResultChange: (res: AudioMasterResult | null) => void;
  onBusyChange?: (busy: boolean) => void;
  autoStartToken?: number;
}

export function AudioMasterPage({
  settings,
  mediaInfo,
  audioResult,
  onAudioResultChange,
  onBusyChange,
  autoStartToken = 0,
}: Props) {
  const [gameTrack, setGameTrack] = useState(settings.default_game_track || 2);
  const [micTrack, setMicTrack] = useState(settings.default_mic_track || 3);
  const [preset, setPreset] = useState<AudioPreset>(() => {
    try {
      const saved = localStorage.getItem(AUDIO_PRESET_KEY);
      if (saved) return { ...DEFAULT_AUDIO_PRESET, ...JSON.parse(saved) };
    } catch {}
    return DEFAULT_AUDIO_PRESET;
  });
  const [showOptions, setShowOptions] = useState(false);

  useEffect(() => {
    localStorage.setItem(AUDIO_PRESET_KEY, JSON.stringify(preset));
  }, [preset]);

  const [previewSec, setPreviewSec] = useState(0);
  const [previewPair, setPreviewPair] = useState<AudioPreviewPair | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("Selecione um vídeo .mkv no topo.");
  const [error, setError] = useState<string | null>(null);

  const mediaInfoRef = useRef<MediaInfo | null>(mediaInfo);
  mediaInfoRef.current = mediaInfo;
  const lastAutoTokenRef = useRef(0);

  useEffect(() => {
    onBusyChange?.(processing);
  }, [processing, onBusyChange]);

  useEffect(() => {
    if (mediaInfo) {
      const hasGame = mediaInfo.tracks.some((t) => t.track_number === settings.default_game_track);
      const hasMic = mediaInfo.tracks.some((t) => t.track_number === settings.default_mic_track);
      setGameTrack(hasGame ? settings.default_game_track : 0);
      setMicTrack(hasMic ? settings.default_mic_track : mediaInfo.tracks[0]?.track_number ?? 1);
      setPreviewPair(null);
      setError(null);
      if (!processing) {
        setProgress(audioResult ? 1 : 0);
        setStatus(
          audioResult
            ? "Faixa 1 atualizada (-14 LUFS)."
            : "Pronto para masterizar a Faixa 1 (-14 LUFS)."
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaInfo, settings.default_game_track, settings.default_mic_track, audioResult]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    api
      .onAudioMasterEvent((ev) => {
        if (cancelled) return;
        setProgress(ev.progress);
        setStatus(ev.message);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  const handlePreview = async () => {
    if (!mediaInfo) return;
    setLoadingPreview(true);
    setError(null);
    try {
      const pair = await api.prepareMasterPreview(
        mediaInfo.path,
        gameTrack,
        micTrack,
        previewSec,
        preset
      );
      setPreviewPair(pair);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoadingPreview(false);
    }
  };

  const runMaster = async (gameOverride?: number, micOverride?: number) => {
    const currentMedia = mediaInfoRef.current;
    if (!currentMedia || processing) return;
    const gTrack = gameOverride ?? gameTrack;
    const mTrack = micOverride ?? micTrack;
    setProcessing(true);
    setProgress(0.05);
    setError(null);
    setStatus("Iniciando análise 2-pass de volume...");
    try {
      const res = await api.runAudioMaster({
        media_path: currentMedia.path,
        game_track: gTrack,
        mic_track: mTrack,
        preset,
      });
      onAudioResultChange(res);
      setProgress(1);
    } catch (err) {
      const msg = String(err);
      if (msg.toLowerCase().includes("cancelada")) {
        setStatus("Masterização cancelada.");
        setError(null);
      } else {
        setError(msg);
      }
      setProgress(0);
    } finally {
      setProcessing(false);
    }
  };

  // Auto-inicia masterização após seleção do vídeo (quando liberado pelo App)
  useEffect(() => {
    if (!autoStartToken || autoStartToken === lastAutoTokenRef.current) return;
    if (!mediaInfo || processing) return;
    lastAutoTokenRef.current = autoStartToken;
    const hasGame = mediaInfo.tracks.some((t) => t.track_number === settings.default_game_track);
    const hasMic = mediaInfo.tracks.some((t) => t.track_number === settings.default_mic_track);
    const gTrack = hasGame ? settings.default_game_track : 0;
    const mTrack = hasMic ? settings.default_mic_track : mediaInfo.tracks[0]?.track_number ?? 1;
    setGameTrack(gTrack);
    setMicTrack(mTrack);
    runMaster(gTrack, mTrack);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStartToken, mediaInfo]);

  const parentFolder = audioResult
    ? audioResult.output_path.replace(/[\\/][^\\/]+$/, "")
    : null;
  const isDone = !processing && audioResult !== null;

  return (
    <section className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3">
      {/* Cabeçalho Minimalista: Título + Opções + Ação */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <FileAudio className="w-4 h-4 text-emerald-400 shrink-0" />
          <h3 className="text-sm font-bold text-white truncate">2. Áudio</h3>
          {isDone && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowOptions((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800/80 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
            title="Opções de faixas, EQ e prévia"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {showOptions ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>

          {!processing ? (
            <button
              type="button"
              onClick={() => runMaster()}
              disabled={!mediaInfo}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Wand2 className="w-3.5 h-3.5" />
              {isDone ? "Reprocessar" : "Masterizar"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => api.cancelAudioMaster()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-600"
            >
              <Square className="w-3.5 h-3.5" />
              Cancelar
            </button>
          )}
        </div>
      </div>

      {/* Barra de Progresso */}
      <div className="space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className="h-full bg-emerald-500 transition-all duration-300"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
        <p className="text-[11px] text-zinc-400 truncate" title={status}>
          {status}
        </p>
      </div>

      {/* Opções Retráteis */}
      {showOptions && (
          <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-xs">
            {mediaInfo && mediaInfo.tracks.length > 0 && (
              <div className="space-y-2">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">Faixa do Microfone (Voz)</label>
                  <select
                    value={micTrack}
                    onChange={(e) => setMicTrack(Number(e.target.value))}
                    disabled={processing}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                  >
                    {mediaInfo.tracks.map((t) => (
                      <option key={t.track_number} value={t.track_number}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400">Faixa do Jogo (Fundo)</label>
                  <select
                    value={gameTrack}
                    onChange={(e) => setGameTrack(Number(e.target.value))}
                    disabled={processing}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                  >
                    <option value={0}>Sem faixa separada de jogo</option>
                    {mediaInfo.tracks.map((t) => (
                      <option key={t.track_number} value={t.track_number}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Sliders EQ / Volume */}
            <div className="space-y-2 border-t border-zinc-800 pt-2">
              <label className="block space-y-0.5">
                <div className="flex justify-between text-[11px] text-zinc-300">
                  <span>Redução de ruído</span>
                  <span className="font-mono text-indigo-300">{preset.noise_reduction_db} dB</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={15}
                  step={1}
                  value={preset.noise_reduction_db}
                  onChange={(e) => setPreset({ ...preset, noise_reduction_db: Number(e.target.value) })}
                  className="w-full accent-indigo-500"
                />
              </label>

              <label className="block space-y-0.5">
                <div className="flex justify-between text-[11px] text-zinc-300">
                  <span>Corte de graves (Highpass)</span>
                  <span className="font-mono text-indigo-300">{preset.highpass_hz} Hz</span>
                </div>
                <input
                  type="range"
                  min={50}
                  max={150}
                  step={5}
                  value={preset.highpass_hz}
                  onChange={(e) => setPreset({ ...preset, highpass_hz: Number(e.target.value) })}
                  className="w-full accent-indigo-500"
                />
              </label>

              <label className="block space-y-0.5">
                <div className="flex justify-between text-[11px] text-zinc-300">
                  <span>Desabafar (280 Hz)</span>
                  <span className="font-mono text-indigo-300">{preset.mud_cut_db} dB</span>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={3}
                  step={0.5}
                  value={preset.mud_cut_db}
                  onChange={(e) => setPreset({ ...preset, mud_cut_db: Number(e.target.value) })}
                  className="w-full accent-indigo-500"
                />
              </label>

              <label className="block space-y-0.5">
                <div className="flex justify-between text-[11px] text-zinc-300">
                  <span>Clareza (3.2 kHz) / Brilho (8 kHz)</span>
                  <span className="font-mono text-indigo-300">
                    {preset.presence_db > 0 ? `+${preset.presence_db}` : preset.presence_db} / {preset.treble_db > 0 ? `+${preset.treble_db}` : preset.treble_db} dB
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="range"
                    min={-3}
                    max={6}
                    step={0.5}
                    value={preset.presence_db}
                    onChange={(e) => setPreset({ ...preset, presence_db: Number(e.target.value) })}
                    className="w-full accent-indigo-500"
                  />
                  <input
                    type="range"
                    min={-3}
                    max={6}
                    step={0.5}
                    value={preset.treble_db}
                    onChange={(e) => setPreset({ ...preset, treble_db: Number(e.target.value) })}
                    className="w-full accent-indigo-500"
                  />
                </div>
              </label>

              <label className="block space-y-0.5">
                <div className="flex justify-between text-[11px] text-zinc-300">
                  <span>Voz / Jogo (LUFS)</span>
                  <span className="font-mono text-emerald-300">{preset.voice_lufs} / {preset.game_lufs}</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="range"
                    min={-18}
                    max={-12}
                    step={0.5}
                    value={preset.voice_lufs}
                    onChange={(e) => setPreset({ ...preset, voice_lufs: Number(e.target.value) })}
                    className="w-full accent-emerald-500"
                  />
                  <input
                    type="range"
                    min={-30}
                    max={-16}
                    step={1}
                    value={preset.game_lufs}
                    onChange={(e) => setPreset({ ...preset, game_lufs: Number(e.target.value) })}
                    className="w-full accent-amber-500"
                  />
                </div>
              </label>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setPreset(DEFAULT_AUDIO_PRESET)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <RotateCcw className="w-3 h-3" />
                  Restaurar padrão
                </button>
              </div>
            </div>

            {/* Prévia 15s Antes vs Depois */}
            {mediaInfo && (
              <div className="space-y-2 border-t border-zinc-800 pt-2">
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.floor(mediaInfo.duration - 15))}
                    value={previewSec}
                    onChange={(e) => setPreviewSec(Number(e.target.value))}
                    className="flex-1 accent-indigo-500"
                  />
                  <span className="font-mono text-[11px] text-zinc-400 w-14 text-right">
                    {formatTimestamp(previewSec)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handlePreview}
                  disabled={loadingPreview || processing}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                >
                  {loadingPreview ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Headphones className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  Comparar 15s (Antes vs Depois)
                </button>

                {previewPair && (
                  <div className="space-y-2 pt-1">
                    <div className="space-y-1">
                      <div className="text-[10px] text-zinc-400">Antes (Original)</div>
                      <audio controls src={api.toAssetUrl(previewPair.original_path)} className="w-full h-8" />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[10px] text-emerald-300">Depois (-14 LUFS)</div>
                      <audio controls src={api.toAssetUrl(previewPair.mastered_path)} className="w-full h-8" />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Resultado */}
      {audioResult ? (
        <div className="rounded-lg border border-emerald-800/70 bg-emerald-950/30 p-3 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Faixa 1 atualizada no vídeo!</span>
          </div>
          <p className="text-[11px] text-zinc-300 leading-relaxed">
            {audioResult.mic_measured_lufs ? (
              <>
                Original — Mic: <strong>{audioResult.mic_measured_lufs} LUFS</strong>
                {audioResult.game_measured_lufs && (
                  <> · Jogo: <strong>{audioResult.game_measured_lufs} LUFS</strong></>
                )}{" "}
                → Padronizado em <strong>{preset.voice_lufs} LUFS</strong> (Faixas 2 e 3 originais preservadas).
              </>
            ) : (
              <>
                Faixa 1 já padronizada em <strong>{preset.voice_lufs} LUFS</strong> (detectado no vídeo; Faixas 2 e 3 originais preservadas).
              </>
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => api.openPath(audioResult.output_path)}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
            >
              <ExternalLink className="w-3 h-3" />
              Abrir vídeo
            </button>
            {parentFolder && (
              <button
                type="button"
                onClick={() => api.openPath(parentFolder)}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700"
              >
                <FolderOpen className="w-3 h-3" />
                Abrir pasta
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-4 text-center text-xs text-zinc-500">
          Clique em <strong>Masterizar Áudio</strong> para tratar a voz e padronizar a Faixa 1 em -14 LUFS.
        </div>
      )}
    </section>
  );
}
