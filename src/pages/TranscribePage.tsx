import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Headphones,
  Loader2,
  Mic,
  Play,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import { Modal } from "../components/Modal";
import {
  api,
  defaultTranscriptPath,
  formatTimestamp,
  formatTranscriptText,
} from "../lib/tauri";
import type {
  AppSettings,
  MediaInfo,
  SeriesProfile,
  TranscriptSegment,
} from "../types";

interface Props {
  settings: AppSettings;
  series: SeriesProfile[];
  selectedSeriesId: string;
  mediaInfo: MediaInfo | null;
  segments: TranscriptSegment[];
  onSegmentsChange: (segs: TranscriptSegment[]) => void;
  onBusyChange?: (busy: boolean) => void;
  autoStartToken?: number;
  onWavExtracted?: (mediaPath: string) => void;
  onWavExtractAborted?: (mediaPath: string) => void;
}

export function TranscribePage({
  settings,
  series,
  selectedSeriesId,
  mediaInfo,
  segments,
  onSegmentsChange,
  onBusyChange,
  autoStartToken = 0,
  onWavExtracted,
  onWavExtractAborted,
}: Props) {
  const [selectedTrack, setSelectedTrack] = useState<number>(settings.default_mic_track || 3);
  const [vadFilter, setVadFilter] = useState(true);
  const [optionsOpen, setOptionsOpen] = useState(false);

  const [previewStart, setPreviewStart] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("Aguardando vídeo.");
  const [savedPath, setSavedPath] = useState<string | null>(null);

  const previewRef = useRef<HTMLTextAreaElement | null>(null);
  const segmentsRef = useRef<TranscriptSegment[]>(segments);
  segmentsRef.current = segments;
  const mediaInfoRef = useRef<MediaInfo | null>(mediaInfo);
  mediaInfoRef.current = mediaInfo;
  const transcribeStartedAtRef = useRef<number | null>(null);
  const wavNotifiedRef = useRef(false);
  const lastAutoTokenRef = useRef(0);
  const onWavExtractedRef = useRef(onWavExtracted);
  onWavExtractedRef.current = onWavExtracted;
  const onWavExtractAbortedRef = useRef(onWavExtractAborted);
  onWavExtractAbortedRef.current = onWavExtractAborted;

  const activeSeries = series.find((s) => s.id === selectedSeriesId) ?? null;

  useEffect(() => {
    onBusyChange?.(isRunning);
  }, [isRunning, onBusyChange]);

  useEffect(() => {
    if (mediaInfo && mediaInfo.tracks.length > 0) {
      const preferred = mediaInfo.tracks.find(
        (t) => t.track_number === settings.default_mic_track
      );
      setSelectedTrack(preferred ? preferred.track_number : mediaInfo.tracks[0].track_number);
      setPreviewStart(0);
      setPreviewUrl(null);
      const expectedPath = defaultTranscriptPath(mediaInfo.path);
      if (segmentsRef.current.length > 0) {
        setProgress(1);
        setSavedPath(expectedPath);
        setStatus(`Carregada (${segmentsRef.current.length} trechos).`);
      } else {
        setProgress(0);
        setSavedPath(null);
        setStatus(`Pronto (${mediaInfo.tracks.length} faixas).`);
      }
    }
  }, [mediaInfo, settings.default_mic_track]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    api
      .onTranscribeEvent((ev) => {
        if (cancelled) return;
        if (ev.type === "status" && ev.message) {
          // Assim que sai da extração FFmpeg e entra no Python/Qwen3-ASR, o .mkv está livre
          if (!ev.message.startsWith("Extraindo faixa") && !wavNotifiedRef.current) {
            wavNotifiedRef.current = true;
            const currentPath = mediaInfoRef.current?.path;
            if (currentPath) onWavExtractedRef.current?.(currentPath);
          }
          if (ev.message.startsWith("Transcrevendo")) {
            transcribeStartedAtRef.current = Date.now();
          }
          setStatus(ev.message);
        } else if (ev.type === "segment" && ev.segment) {
          const el = previewRef.current;
          const atBottom =
            !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          const next = [...segmentsRef.current, ev.segment];
          segmentsRef.current = next;
          onSegmentsChange(next);
          if (atBottom && el) {
            requestAnimationFrame(() => {
              el.scrollTop = el.scrollHeight;
            });
          }
        } else if (ev.type === "progress" && typeof ev.ratio === "number") {
          if (!wavNotifiedRef.current) {
            wavNotifiedRef.current = true;
            const currentPath = mediaInfoRef.current?.path;
            if (currentPath) onWavExtractedRef.current?.(currentPath);
          }
          setProgress(ev.ratio);
          if (transcribeStartedAtRef.current === null) {
            transcribeStartedAtRef.current = Date.now();
          }
          if (typeof ev.current === "number" && typeof ev.duration === "number") {
            let etaText = "";
            if (ev.ratio > 0.01 && ev.ratio < 1.0 && transcribeStartedAtRef.current) {
              const elapsedSec = (Date.now() - transcribeStartedAtRef.current) / 1000;
              const remainingSec = Math.max(0, (elapsedSec / ev.ratio) * (1 - ev.ratio));
              etaText = ` · Falta ~${formatTimestamp(remainingSec)}`;
            }
            setStatus(
              `${Math.round(ev.ratio * 100)}% (${formatTimestamp(
                ev.current
              )} / ${formatTimestamp(ev.duration)})${etaText}`
            );
          }
        } else if (ev.type === "done" && ev.data) {
          setIsRunning(false);
          setProgress(1);
          segmentsRef.current = ev.data.segments;
          onSegmentsChange(ev.data.segments);
          const devLabel = ev.data.device_used === "cuda" ? "GPU" : "CPU";
          const currentMedia = mediaInfoRef.current;
          if (currentMedia) {
            const autoPath = defaultTranscriptPath(currentMedia.path);
            const content = formatTranscriptText(ev.data.segments, true);
            api
              .saveTextFile(autoPath, content)
              .then(() => {
                setSavedPath(autoPath);
                setStatus(
                  `Concluído (${devLabel}) · ${ev.data!.segments.length} trechos salvos.`
                );
              })
              .catch((err) => {
                setStatus(`Concluído (${devLabel}), erro ao salvar: ${String(err)}`);
              });
          } else {
            setStatus(`Concluído (${devLabel}) · ${ev.data.segments.length} trechos.`);
          }
        } else if (ev.type === "cancelled") {
          setIsRunning(false);
          if (!wavNotifiedRef.current) {
            const currentPath = mediaInfoRef.current?.path;
            if (currentPath) onWavExtractAbortedRef.current?.(currentPath);
          }
          setStatus("Transcrição cancelada.");
        } else if (ev.type === "error") {
          setIsRunning(false);
          if (!wavNotifiedRef.current) {
            const currentPath = mediaInfoRef.current?.path;
            if (currentPath) onWavExtractAbortedRef.current?.(currentPath);
          }
          setStatus(`Erro: ${ev.message || "Falha na transcrição"}`);
        }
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
  }, [onSegmentsChange]);

  const startTranscription = async (trackOverride?: number) => {
    const currentMedia = mediaInfoRef.current;
    if (!currentMedia || isRunning) return;
    const trackToUse = trackOverride ?? selectedTrack;
    segmentsRef.current = [];
    transcribeStartedAtRef.current = null;
    wavNotifiedRef.current = false;
    onSegmentsChange([]);
    setProgress(0.02);
    setSavedPath(null);
    setIsRunning(true);
    setStatus(`Extraindo faixa ${trackToUse} e iniciando transcrição...`);
    try {
      await api.startTranscription({
        media_path: currentMedia.path,
        track_number: trackToUse,
        vad_filter: vadFilter,
        prompt: activeSeries?.context_prompt ?? "",
      });
    } catch (err) {
      setIsRunning(false);
      setProgress(0);
      if (!wavNotifiedRef.current) {
        onWavExtractAbortedRef.current?.(currentMedia.path);
      }
      setStatus(`Erro ao iniciar: ${String(err)}`);
    }
  };

  // Auto-inicia quando disparado pelo fluxo do episódio
  useEffect(() => {
    if (autoStartToken === 0) {
      lastAutoTokenRef.current = 0;
      return;
    }
    if (autoStartToken === lastAutoTokenRef.current) return;
    if (!mediaInfo || isRunning) return;
    lastAutoTokenRef.current = autoStartToken;
    const preferred = mediaInfo.tracks.find(
      (t) => t.track_number === settings.default_mic_track
    );
    const trackToUse = preferred
      ? preferred.track_number
      : mediaInfo.tracks[0]?.track_number ?? 1;
    setSelectedTrack(trackToUse);
    void startTranscription(trackToUse);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStartToken, mediaInfo]);

  const handleLoadAudioPreview = async (startOverride?: number) => {
    if (!mediaInfo) return;
    const start = Math.max(0, startOverride ?? previewStart);
    setPreviewStart(start);
    setLoadingPreview(true);
    try {
      const clipPath = await api.prepareAudioPreview(mediaInfo.path, selectedTrack, start, 30);
      setPreviewUrl(api.toAssetUrl(clipPath));
    } catch (err) {
      setStatus(`Erro ao gerar prévia: ${String(err)}`);
    } finally {
      setLoadingPreview(false);
    }
  };

  const formattedText = formatTranscriptText(segments, true);
  const isDone = !isRunning && segments.length > 0;

  return (
    <section className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3">
      {/* Cabeçalho Minimalista: Título + Ajustes (modal) + Ação */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Mic className="h-4 w-4 shrink-0 text-indigo-400" />
          <h3 className="truncate text-sm font-bold text-white">Transcrição</h3>
          {isDone && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setOptionsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
            title="Configurações de transcrição"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Ajustes</span>
          </button>

          {!isRunning ? (
            <button
              type="button"
              onClick={() => void startTranscription()}
              disabled={!mediaInfo}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {isDone ? "Refazer" : "Transcrever"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void api.cancelTranscription()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-600"
            >
              <Square className="h-3.5 w-3.5" />
              Cancelar
            </button>
          )}
        </div>
      </div>

      {/* Barra de Progresso */}
      <div className="space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className={`h-full transition-all duration-200 ${
              isDone ? "bg-emerald-500" : "bg-indigo-500"
            }`}
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span className="truncate" title={status}>
            {status}
          </span>
          {savedPath && (
            <button
              type="button"
              onClick={() => void api.openPath(savedPath)}
              className="shrink-0 text-indigo-400 hover:underline"
            >
              Abrir .txt
            </button>
          )}
        </div>
      </div>

      {/* Prévia da transcrição */}
      <textarea
        ref={previewRef}
        readOnly
        value={formattedText}
        placeholder="Os trechos transcritos aparecerão aqui em tempo real..."
        className="min-h-[260px] flex-1 w-full resize-y rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 focus:outline-none"
      />

      {/* Modal de Configurações de Transcrição */}
      <Modal
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        title="Configurações de Transcrição"
        subtitle="Escolha a faixa de voz, teste 30s e ajuste o corte de silêncio"
        size="md"
        footer={
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setOptionsOpen(false)}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              Concluir
            </button>
          </div>
        }
      >
        <div className="space-y-4 text-xs">
          {mediaInfo && mediaInfo.tracks.length > 0 && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">Faixa de Áudio</label>
                <select
                  value={selectedTrack}
                  onChange={(e) => {
                    setSelectedTrack(Number(e.target.value));
                    setPreviewUrl(null);
                  }}
                  disabled={isRunning}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                >
                  {mediaInfo.tracks.map((t) => (
                    <option key={t.track_number} value={t.track_number}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
                <div className="text-[11px] font-medium text-zinc-300">Prévia da faixa (30s)</div>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.floor(mediaInfo.duration))}
                    value={previewStart}
                    onChange={(e) => setPreviewStart(Number(e.target.value))}
                    className="flex-1 accent-indigo-500"
                  />
                  <span className="w-16 text-right font-mono text-[11px] text-zinc-400">
                    {formatTimestamp(previewStart)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleLoadAudioPreview()}
                  disabled={loadingPreview || isRunning}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                >
                  {loadingPreview ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Headphones className="h-3.5 w-3.5 text-indigo-400" />
                  )}
                  Ouvir 30s da faixa
                </button>

                {previewUrl && (
                  <audio controls autoPlay src={previewUrl} className="h-9 w-full" />
                )}
              </div>
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={vadFilter}
              onChange={(e) => setVadFilter(e.target.checked)}
              disabled={isRunning}
              className="rounded accent-indigo-500"
            />
            <div>
              <div className="font-medium">Cortar silêncio (VAD)</div>
              <div className="text-[11px] text-zinc-500">
                Ignora pausas sem fala para acelerar a transcrição e evitar alucinações.
              </div>
            </div>
          </label>
        </div>
      </Modal>
    </section>
  );
}
