import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowRight,
  CheckCircle2,
  Circle,
  Film,
  Gamepad2,
  Loader2,
  Plus,
  RefreshCw,
  Settings2,
  Upload,
} from "lucide-react";
import {
  api,
  formatTimestamp,
  parseSeoText,
  parseTranscriptText,
  scannedFramesToExtracted,
} from "../lib/tauri";
import type {
  AudioMasterResult,
  ExtractedFrame,
  MediaInfo,
  PreparedEpisode,
  SeriesProfile,
  ThumbnailResult,
  TranscriptSegment,
  YoutubeEpisodeEstimate,
  YoutubeSeoResult,
  YoutubeUploadResult,
} from "../types";

const SUPPORTED_EXTS = new Set([
  "mkv",
  "mp4",
  "mov",
  "webm",
  "avi",
  "wav",
  "mp3",
  "m4a",
]);

interface NewEpisodeSetupProps {
  series: SeriesProfile[];
  selectedSeriesId: string;
  onSelectedSeriesIdChange: (id: string) => void;
  onOpenSeriesModal: (mode: "list" | "create") => void;
  onStartEpisode: (prepared: PreparedEpisode) => void;
  disableDragDrop?: boolean;
  youtubeConnected?: boolean;
}

export function NewEpisodeSetup({
  series,
  selectedSeriesId,
  onSelectedSeriesIdChange,
  onOpenSeriesModal,
  onStartEpisode,
  disableDragDrop = false,
  youtubeConnected = false,
}: NewEpisodeSetupProps) {
  const [draftMedia, setDraftMedia] = useState<MediaInfo | null>(null);
  const [draftSegments, setDraftSegments] = useState<TranscriptSegment[]>([]);
  const [draftSeo, setDraftSeo] = useState<YoutubeSeoResult | null>(null);
  const [draftFrames, setDraftFrames] = useState<ExtractedFrame[]>([]);
  const [draftThumbs, setDraftThumbs] = useState<ThumbnailResult[]>([]);
  const [draftAudio, setDraftAudio] = useState<AudioMasterResult | null>(null);
  const [draftYoutube, setDraftYoutube] = useState<YoutubeUploadResult | null>(null);
  const [episodeInput, setEpisodeInput] = useState("");
  const [episodeOrigin, setEpisodeOrigin] = useState<"none" | "youtube" | "seo" | "manual">("none");
  const [estimate, setEstimate] = useState<YoutubeEpisodeEstimate | null>(null);
  const [estimatingEpisode, setEstimatingEpisode] = useState(false);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  const seriesRef = useRef(series);
  seriesRef.current = series;
  const selectedSeriesIdRef = useRef(selectedSeriesId);
  selectedSeriesIdRef.current = selectedSeriesId;
  const episodeOriginRef = useRef(episodeOrigin);
  episodeOriginRef.current = episodeOrigin;
  const estimateRef = useRef<YoutubeEpisodeEstimate | null>(estimate);
  estimateRef.current = estimate;
  const estimateCacheRef = useRef<Map<string, YoutubeEpisodeEstimate>>(new Map());
  const estimateReqIdRef = useRef(0);
  const pinnedSeoRef = useRef<{ seriesId: string; episode: number } | null>(null);
  const manualEditSeriesRef = useRef<string | null>(null);
  const prevSeriesIdRef = useRef<string>("");
  const disableDragRef = useRef(disableDragDrop);
  disableDragRef.current = disableDragDrop;
  const loadingRef = useRef(loadingMedia);
  loadingRef.current = loadingMedia;

  const activeSeries = series.find((s) => s.id === selectedSeriesId) ?? null;

  const fetchEpisodeEstimate = useCallback(
    async (targetSeries: SeriesProfile, forceRefresh = false) => {
      const cacheKey = `${targetSeries.id}|${targetSeries.youtube_playlist_id || ""}|${targetSeries.game_name}`;
      const reqId = ++estimateReqIdRef.current;

      const applyIfAllowed = (res: YoutubeEpisodeEstimate) => {
        setEstimate(res);
        const shouldApply =
          forceRefresh ||
          (pinnedSeoRef.current?.seriesId !== targetSeries.id &&
            manualEditSeriesRef.current !== targetSeries.id);
        if (shouldApply) {
          if (forceRefresh) {
            pinnedSeoRef.current = null;
            manualEditSeriesRef.current = null;
          }
          setEpisodeInput(String(res.next_episode));
          setEpisodeOrigin("youtube");
        }
      };

      if (!forceRefresh && estimateCacheRef.current.has(cacheKey)) {
        const cached = estimateCacheRef.current.get(cacheKey)!;
        setEstimatingEpisode(false);
        applyIfAllowed(cached);
        return;
      }

      setEstimatingEpisode(true);
      try {
        const res = await api.estimateYoutubeEpisode({
          game_name: targetSeries.game_name,
          playlist_id: targetSeries.youtube_playlist_id || null,
          title_pattern: targetSeries.title_pattern,
        });
        if (estimateReqIdRef.current !== reqId) return;
        estimateCacheRef.current.set(cacheKey, res);
        applyIfAllowed(res);
      } catch {
        if (estimateReqIdRef.current !== reqId) return;
        setEstimate(null);
      } finally {
        if (estimateReqIdRef.current === reqId) {
          setEstimatingEpisode(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!activeSeries) {
      estimateReqIdRef.current += 1;
      prevSeriesIdRef.current = "";
      setEstimate(null);
      setEstimatingEpisode(false);
      return;
    }

    const seriesChanged = prevSeriesIdRef.current !== activeSeries.id;
    prevSeriesIdRef.current = activeSeries.id;

    if (seriesChanged) {
      manualEditSeriesRef.current = null;
      if (pinnedSeoRef.current?.seriesId === activeSeries.id) {
        setEpisodeInput(String(pinnedSeoRef.current.episode));
        setEpisodeOrigin("seo");
      } else {
        setEpisodeInput("");
        setEpisodeOrigin("none");
        setEstimate(null);
      }
    }

    if (youtubeConnected) {
      void fetchEpisodeEstimate(activeSeries, false);
    } else {
      setEstimate(null);
      setEstimatingEpisode(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    youtubeConnected,
    selectedSeriesId,
    activeSeries?.youtube_playlist_id,
    activeSeries?.game_name,
    fetchEpisodeEstimate,
  ]);

  const inspectVideoFile = useCallback(
    async (filePath: string) => {
      const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
      if (!SUPPORTED_EXTS.has(ext)) {
        setMediaError(
          `Formato não suportado (.${ext || "?"}). Use .mkv, .mp4, .mov, .webm, .avi, .wav, .mp3 ou .m4a.`
        );
        return;
      }

      setLoadingMedia(true);
      setMediaError(null);
      try {
        const [info, scan] = await Promise.all([
          api.probeMedia(filePath),
          api.scanEpisodeFiles(filePath),
        ]);

        let loadedSegments: TranscriptSegment[] = [];
        let loadedSeo: YoutubeSeoResult | null = null;
        let loadedFrames: ExtractedFrame[] = [];
        let loadedThumbs: ThumbnailResult[] = [];
        let loadedAudio: AudioMasterResult | null = null;
        let loadedYoutube: YoutubeUploadResult | null = null;
        let loadedEpisodeNumber: number | null = null;

        if (scan.transcript_path) {
          try {
            const existingText = await api.readTextFile(scan.transcript_path);
            const parsed = parseTranscriptText(existingText);
            if (parsed.length > 0) loadedSegments = parsed;
          } catch {
            // Sem transcrição legível
          }
        }

        let targetSeriesId = selectedSeriesIdRef.current;

        if (scan.seo_path) {
          try {
            const seoText = await api.readTextFile(scan.seo_path);
            const parsedSeo = parseSeoText(seoText);
            if (parsedSeo) {
              loadedSeo = parsedSeo.seo;
              if (
                parsedSeo.series_id &&
                seriesRef.current.some((s) => s.id === parsedSeo.series_id)
              ) {
                targetSeriesId = parsedSeo.series_id;
                onSelectedSeriesIdChange(parsedSeo.series_id);
              }
              if (
                typeof parsedSeo.episode_number === "number" &&
                parsedSeo.episode_number >= 1
              ) {
                loadedEpisodeNumber = parsedSeo.episode_number;
              }
            }
          } catch {
            // Sem SEO legível
          }
        }

        if (scan.reference_frames.length > 0) {
          loadedFrames = scannedFramesToExtracted(scan.reference_frames);
        }

        if (scan.thumbnails.length > 0) {
          loadedThumbs = scan.thumbnails.map((t) => ({
            path: t.path,
            width: t.width,
            height: t.height,
            size_bytes: t.size_bytes,
            model: "",
          }));
        }

        if (info.tracks[0]?.title?.toLowerCase().includes("final master")) {
          loadedAudio = {
            output_path: filePath,
            mic_measured_lufs: "",
            game_measured_lufs: null,
          };
        }

        if (scan.youtube_path) {
          try {
            const ytText = await api.readTextFile(scan.youtube_path);
            const parsedYt = JSON.parse(ytText) as YoutubeUploadResult;
            if (parsedYt && typeof parsedYt.video_id === "string" && parsedYt.video_id) {
              loadedYoutube = parsedYt;
            }
          } catch {
            // Sem youtube.json legível
          }
        }

        setDraftSegments(loadedSegments);
        setDraftSeo(loadedSeo);
        setDraftFrames(loadedFrames);
        setDraftThumbs(loadedThumbs);
        setDraftAudio(loadedAudio);
        setDraftYoutube(loadedYoutube);
        if (loadedEpisodeNumber !== null) {
          pinnedSeoRef.current = {
            seriesId: targetSeriesId,
            episode: loadedEpisodeNumber,
          };
          manualEditSeriesRef.current = null;
          setEpisodeInput(String(loadedEpisodeNumber));
          setEpisodeOrigin("seo");
        } else {
          pinnedSeoRef.current = null;
          if (episodeOriginRef.current === "seo") {
            const est = estimateRef.current;
            if (est) {
              setEpisodeInput(String(est.next_episode));
              setEpisodeOrigin("youtube");
            } else {
              setEpisodeInput("");
              setEpisodeOrigin("none");
            }
          }
        }
        setDraftMedia(info);
      } catch (err) {
        setMediaError(`Erro ao ler vídeo: ${String(err)}`);
      } finally {
        setLoadingMedia(false);
      }
    },
    [onSelectedSeriesIdChange]
  );

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (cancelled) return;
        if (disableDragRef.current || loadingRef.current) {
          setIsDraggingOver(false);
          return;
        }
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setIsDraggingOver(true);
        } else if (event.payload.type === "leave") {
          setIsDraggingOver(false);
        } else if (event.payload.type === "drop") {
          setIsDraggingOver(false);
          const droppedPath = event.payload.paths[0];
          if (droppedPath) {
            void inspectVideoFile(droppedPath);
          }
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Ambiente fora do Tauri (browser puro)
      });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [inspectVideoFile]);

  const handlePickVideo = async () => {
    if (loadingMedia) return;
    const filePath = await api.pickVideoFile();
    if (!filePath) return;
    await inspectVideoFile(filePath);
  };

  const parsedEp = parseInt(episodeInput.trim(), 10);
  const episodeNumber = Number.isFinite(parsedEp) && parsedEp >= 1 ? parsedEp : null;
  const hasSeries = Boolean(selectedSeriesId);
  const needsEpisode = hasSeries && episodeNumber === null;
  const canStart = Boolean(draftMedia) && !needsEpisode && !loadingMedia;

  const needsTranscribe = draftSegments.length === 0;
  const needsAudio = draftAudio === null;
  const willAutoProcess = needsTranscribe || needsAudio;

  let actionLabel = "Iniciar e Processar";
  let actionHint = "Selecione um vídeo para começar.";
  if (draftMedia) {
    if (needsEpisode) {
      actionLabel = "Informe o Ep #";
      actionHint = "Preencha o número do episódio para a série selecionada.";
    } else if (needsTranscribe && needsAudio) {
      actionLabel = "Iniciar e Processar";
      actionHint = "Inicia Transcrição e Masterização automaticamente.";
    } else if (needsTranscribe) {
      actionLabel = "Iniciar e Processar";
      actionHint = "Áudio já pronto · inicia apenas a Transcrição automaticamente.";
    } else if (needsAudio) {
      actionLabel = "Iniciar e Processar";
      actionHint = "Transcrição já pronta · inicia apenas a Masterização automaticamente.";
    } else {
      actionLabel = "Abrir Episódio";
      const nextTab = !draftSeo
        ? "SEO"
        : draftThumbs.length === 0
          ? "Thumbnail"
          : "YouTube";
      actionHint = `Processamento concluído · abre direto em ${nextTab}.`;
    }
  }

  const fileName = draftMedia
    ? draftMedia.path.split(/[\\/]/).pop() ?? draftMedia.path
    : null;

  const handleStart = () => {
    if (!draftMedia || !canStart) return;
    onStartEpisode({
      mediaInfo: draftMedia,
      segments: draftSegments,
      seoResult: draftSeo,
      extractedFrames: draftFrames,
      thumbnails: draftThumbs,
      audioResult: draftAudio,
      youtubeResult: draftYoutube,
      seriesId: selectedSeriesId,
      episodeNumber: hasSeries ? episodeNumber : null,
    });
  };

  return (
    <main className="flex flex-1 items-center justify-center overflow-y-auto p-6">
      <div className="w-full max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-900/75 p-6 shadow-2xl space-y-6">
        {/* Título */}
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-white">Novo Vídeo</h1>
          <p className="text-xs text-zinc-400">
            Adicione a gravação, escolha a série e comece o fluxo de processamento, SEO e thumbnail.
          </p>
        </div>

        {/* 1. Área de Vídeo */}
        <div className="space-y-2.5">
          <label className="text-xs font-semibold text-zinc-300">1. Arquivo de vídeo</label>

          {!draftMedia ? (
            <button
              type="button"
              onClick={() => void handlePickVideo()}
              disabled={loadingMedia}
              className={`flex w-full flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed px-6 py-9 text-center transition ${
                isDraggingOver
                  ? "border-indigo-400 bg-indigo-950/35 text-indigo-200"
                  : "border-zinc-700/90 bg-zinc-950/60 text-zinc-300 hover:border-indigo-500/80 hover:bg-zinc-950"
              } disabled:opacity-60`}
            >
              {loadingMedia ? (
                <Loader2 className="h-8 w-8 animate-spin text-indigo-400" />
              ) : (
                <div className="rounded-xl border border-zinc-700 bg-zinc-900 p-3 text-indigo-400">
                  <Upload className="h-6 w-6" />
                </div>
              )}
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-white">
                  {loadingMedia
                    ? "Analisando arquivo e verificando .creator/..."
                    : isDraggingOver
                      ? "Solte o vídeo aqui"
                      : "Arraste um vídeo (.mkv) aqui ou clique para selecionar"}
                </div>
                <div className="text-xs text-zinc-500">
                  Suporta .mkv, .mp4, .mov, .webm, .avi, .wav, .mp3 e .m4a
                </div>
              </div>
            </button>
          ) : (
            <div
              className={`rounded-xl border p-4 space-y-3 transition ${
                isDraggingOver
                  ? "border-indigo-400 bg-indigo-950/30"
                  : "border-zinc-700/80 bg-zinc-950/70"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-600/20 text-indigo-400">
                    <Film className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-white" title={draftMedia.path}>
                      {fileName}
                    </div>
                    <div className="text-xs text-zinc-400">
                      <span className="font-mono">{formatTimestamp(draftMedia.duration)}</span>
                      {" · "}
                      {draftMedia.tracks.length} faixa(s) de áudio
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handlePickVideo()}
                  disabled={loadingMedia}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                >
                  {loadingMedia ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Trocar vídeo
                </button>
              </div>

              {/* Status detectados em .creator/ */}
              <div className="flex flex-wrap gap-1.5 border-t border-zinc-800/80 pt-3">
                <StatusChip
                  done={draftSegments.length > 0}
                  label={
                    draftSegments.length > 0
                      ? `Transcrição (${draftSegments.length} trechos)`
                      : "Transcrição pendente"
                  }
                />
                <StatusChip
                  done={draftAudio !== null}
                  label={draftAudio ? "Áudio masterizado (-14 LUFS)" : "Áudio pendente"}
                />
                <StatusChip
                  done={draftSeo !== null}
                  label={draftSeo ? "SEO salvo" : "SEO pendente"}
                />
                {draftThumbs.length > 0 && (
                  <StatusChip
                    done
                    label={`${draftThumbs.length} thumbnail(s)`}
                  />
                )}
                {draftYoutube !== null && (
                  <StatusChip done label="Enviado ao YouTube" />
                )}
              </div>
            </div>
          )}

          {mediaError && (
            <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3.5 py-2 text-xs text-rose-300">
              {mediaError}
            </div>
          )}
        </div>

        {/* 2. Série e Episódio */}
        <div className="space-y-3 border-t border-zinc-800 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-semibold text-zinc-300">2. Série e Episódio</label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onOpenSeriesModal("list")}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700"
              >
                <Settings2 className="h-3 w-3" />
                Gerenciar
              </button>
              <button
                type="button"
                onClick={() => onOpenSeriesModal("create")}
                className="inline-flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-indigo-300 hover:bg-zinc-700"
              >
                <Plus className="h-3 w-3" />
                Nova série
              </button>
            </div>
          </div>

          <div className="grid max-h-48 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onSelectedSeriesIdChange("")}
              className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition ${
                selectedSeriesId === ""
                  ? "border-emerald-500 bg-emerald-950/20"
                  : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Gamepad2
                  className={`h-4 w-4 shrink-0 ${
                    selectedSeriesId === "" ? "text-emerald-400" : "text-zinc-500"
                  }`}
                />
                <span className="truncate text-xs font-medium text-white">
                  Sem série (avulso)
                </span>
              </span>
              {selectedSeriesId === "" && (
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
              )}
            </button>

            {series.map((item) => {
              const selected = selectedSeriesId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectedSeriesIdChange(item.id)}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                    selected
                      ? "border-emerald-500 bg-emerald-950/20"
                      : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {item.cover_path ? (
                      <img
                        src={api.toAssetUrl(item.cover_path)}
                        alt={item.game_name}
                        className="h-8 w-8 shrink-0 rounded-md border border-zinc-700 object-cover"
                      />
                    ) : (
                      <Gamepad2
                        className={`h-4 w-4 shrink-0 ${
                          selected ? "text-emerald-400" : "text-indigo-400"
                        }`}
                      />
                    )}
                    <span className="truncate text-xs font-medium text-white">
                      {item.game_name}
                    </span>
                  </span>
                  {selected && (
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                  )}
                </button>
              );
            })}
          </div>

          {hasSeries && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${
                  needsEpisode
                    ? "border-amber-500/70 bg-amber-950/20"
                    : "border-zinc-700 bg-zinc-950"
                }`}
              >
                <span
                  className={`text-xs font-semibold ${
                    needsEpisode ? "text-amber-300" : "text-zinc-400"
                  }`}
                >
                  Ep #
                </span>
                <input
                  type="number"
                  min={1}
                  value={episodeInput}
                  onChange={(e) => {
                    manualEditSeriesRef.current = selectedSeriesId || null;
                    pinnedSeoRef.current = null;
                    setEpisodeOrigin("manual");
                    setEpisodeInput(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && canStart) {
                      e.preventDefault();
                      handleStart();
                    }
                  }}
                  placeholder="1"
                  className="w-20 bg-transparent text-sm font-semibold text-white placeholder:text-zinc-500 focus:outline-none"
                />
              </div>
              {estimatingEpisode ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
                  <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />
                  Estimando próximo episódio pelo YouTube...
                </span>
              ) : needsEpisode ? (
                <span className="text-xs text-amber-300">
                  Obrigatório quando uma série está selecionada.
                </span>
              ) : episodeOrigin === "seo" ? (
                <span className="text-xs text-emerald-400">
                  Carregado do SEO salvo deste vídeo.
                </span>
              ) : estimate && episodeOrigin === "youtube" ? (
                <span
                  className="inline-flex items-center gap-1.5 text-xs text-indigo-300"
                  title={estimate.last_video_title ?? undefined}
                >
                  <span>
                    {estimate.last_episode
                      ? `Sugerido pelo YouTube (último: #${estimate.last_episode})`
                      : estimate.matched_videos === 0
                        ? "Sugerido pelo YouTube (1º episódio da série)"
                        : `Sugerido pelo YouTube (${estimate.matched_videos} vídeo(s) na playlist)`}
                  </span>
                  {activeSeries && (
                    <button
                      type="button"
                      onClick={() => void fetchEpisodeEstimate(activeSeries, true)}
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      title="Reestimar pelo YouTube"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ) : estimate &&
                episodeOrigin === "manual" &&
                Number(episodeInput) !== estimate.next_episode ? (
                <button
                  type="button"
                  onClick={() => {
                    manualEditSeriesRef.current = null;
                    setEpisodeInput(String(estimate.next_episode));
                    setEpisodeOrigin("youtube");
                  }}
                  className="text-xs text-indigo-300 underline decoration-indigo-500/40 underline-offset-2 hover:text-indigo-200"
                >
                  Usar sugestão do YouTube (#{estimate.next_episode})
                </button>
              ) : (
                <span className="text-xs text-zinc-500">
                  Será usado no padrão de título e no selo da thumbnail.
                </span>
              )}
            </div>
          )}
        </div>

        {/* Rodapé de Ação */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-5">
          <p className="text-xs text-zinc-400">{actionHint}</p>
          <button
            type="button"
            onClick={handleStart}
            disabled={!canStart}
            className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-45 ${
              willAutoProcess || !draftMedia
                ? "bg-indigo-600 hover:bg-indigo-500"
                : "bg-emerald-600 hover:bg-emerald-500"
            }`}
          >
            <span>{actionLabel}</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </main>
  );
}

function StatusChip({ done, label }: { done: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
        done
          ? "border-emerald-800/70 bg-emerald-950/50 text-emerald-300"
          : "border-zinc-800 bg-zinc-900 text-zinc-400"
      }`}
    >
      {done ? (
        <CheckCircle2 className="h-3 w-3 text-emerald-400" />
      ) : (
        <Circle className="h-2.5 w-2.5 text-zinc-600" />
      )}
      {label}
    </span>
  );
}
