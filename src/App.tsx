import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Cloud,
  CloudOff,
  Cpu,
  Film,
  Gamepad2,
  Image as ImageIcon,
  Loader2,
  Play,
  Settings,
  Sparkles,
  Youtube,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { EpisodeContextModal } from "./components/EpisodeContextModal";
import { NewEpisodeSetup } from "./components/NewEpisodeSetup";
import { SeriesModal } from "./components/SeriesModal";
import { SettingsModal } from "./components/SettingsModal";
import {
  api,
  defaultSeoTextPath,
  defaultYoutubeResultPath,
  formatSeoText,
  formatTimestamp,
} from "./lib/tauri";
import { AudioMasterPage } from "./pages/AudioMasterPage";
import { ThumbnailPage } from "./pages/ThumbnailPage";
import { TranscribePage } from "./pages/TranscribePage";
import { YoutubeSeoPage } from "./pages/YoutubeSeoPage";
import { YoutubeUploadPage } from "./pages/YoutubeUploadPage";
import type {
  AppData,
  AudioMasterResult,
  DriveSyncUiState,
  EpisodeStepId,
  ExtractedFrame,
  GoogleAccountStatus,
  MediaInfo,
  PreparedEpisode,
  ThumbnailResult,
  TranscriptSegment,
  YoutubePlaylist,
  YoutubeSeoResult,
  YoutubeUploadResult,
} from "./types";

export default function App() {
  const [appData, setAppData] = useState<AppData | null>(null);
  const [activeStep, setActiveStep] = useState<EpisodeStepId>("process");
  const [selectedSeriesId, setSelectedSeriesId] = useState("");
  const [episodeNumber, setEpisodeNumber] = useState<number | null>(null);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [seoResult, setSeoResult] = useState<YoutubeSeoResult | null>(null);
  const [extractedFrames, setExtractedFrames] = useState<ExtractedFrame[]>([]);
  const [thumbnails, setThumbnails] = useState<ThumbnailResult[]>([]);
  const [audioResult, setAudioResult] = useState<AudioMasterResult | null>(null);
  const [youtubeResult, setYoutubeResult] = useState<YoutubeUploadResult | null>(null);
  const [transcribeBusy, setTranscribeBusy] = useState(false);
  const [audioBusy, setAudioBusy] = useState(false);
  const [youtubeUploadBusy, setYoutubeUploadBusy] = useState(false);
  const [youtubeStatus, setYoutubeStatus] = useState<GoogleAccountStatus | null>(null);
  const [driveSyncStatus, setDriveSyncStatus] = useState<DriveSyncUiState>({
    status: "idle",
  });
  const [youtubePlaylists, setYoutubePlaylists] = useState<YoutubePlaylist[]>([]);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const autoPushTimerRef = useRef<number | null>(null);
  const driveConnectedRef = useRef(false);
  driveConnectedRef.current = Boolean(youtubeStatus?.drive_connected);
  const [autoTranscribeToken, setAutoTranscribeToken] = useState(0);
  const [autoAudioToken, setAutoAudioToken] = useState(0);
  const tokenCounterRef = useRef(0);
  const pendingAutoAudioPathRef = useRef<string | null>(null);
  const [requestedMomentIdx, setRequestedMomentIdx] = useState<number | null>(null);

  // Modais globais
  const [seriesModal, setSeriesModal] = useState<{
    open: boolean;
    mode: "list" | "create";
  }>({ open: false, mode: "list" });
  const [settingsModal, setSettingsModal] = useState<{
    open: boolean;
    tab: "general" | "face" | "prompts" | "youtube";
  }>({ open: false, tab: "general" });
  const [contextModalOpen, setContextModalOpen] = useState(false);

  const [zoom, setZoom] = useState<number>(() => {
    const saved = Number(localStorage.getItem("creator_console_zoom"));
    return Number.isFinite(saved) && saved >= 0.7 && saved <= 1.6 ? saved : 1.0;
  });

  const clampZoom = (val: number) =>
    Math.round(Math.min(1.6, Math.max(0.7, val)) * 100) / 100;

  useEffect(() => {
    document.documentElement.style.zoom = "";
    getCurrentWebview()
      .setZoom(zoom)
      .catch(() => {
        document.documentElement.style.fontSize = `${Math.round(zoom * 16)}px`;
      });
    localStorage.setItem("creator_console_zoom", String(zoom));
  }, [zoom]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
        e.preventDefault();
        setZoom((z) => clampZoom(z + 0.1));
      } else if (e.key === "-" || e.code === "NumpadSubtract") {
        e.preventDefault();
        setZoom((z) => clampZoom(z - 0.1));
      } else if (e.key === "0" || e.code === "Numpad0") {
        e.preventDefault();
        setZoom(1.0);
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((z) => clampZoom(z + (e.deltaY < 0 ? 0.05 : -0.05)));
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onWheel);
    };
  }, []);

  const refreshYoutubePlaylists = useCallback(async () => {
    setLoadingPlaylists(true);
    try {
      const list = await api.listYoutubePlaylists();
      setYoutubePlaylists(Array.isArray(list) ? list : []);
    } catch {
      setYoutubePlaylists([]);
    } finally {
      setLoadingPlaylists(false);
    }
  }, []);

  const triggerDriveSync = useCallback(async (mode: "auto" | "push" | "pull" = "auto") => {
    setDriveSyncStatus((prev) => ({
      ...prev,
      status: "syncing",
      error: undefined,
    }));
    try {
      const res = await api.syncGoogleDrive(mode);
      if (res?.app_data) {
        setAppData(res.app_data);
        setSelectedSeriesId((prev) => {
          if (prev && res.app_data.series.some((s) => s.id === prev)) {
            return prev;
          }
          return res.app_data.series[0]?.id ?? "";
        });
      }
      const actionLabel: Record<string, string> = {
        pushed: "Enviado para o Google Drive",
        pulled: "Atualizado do Google Drive",
        merged: "Mesclado com o Google Drive",
        up_to_date: "Sincronizado com o Google Drive",
      };
      setDriveSyncStatus({
        status: "synced",
        lastSyncedAtMs: res.sync.last_synced_at_ms,
        lastMessage: actionLabel[res.sync.action] ?? "Sincronizado",
      });
    } catch (err) {
      const msg = String(err);
      const isOffline = msg.toLowerCase().includes("sem conexão");
      setDriveSyncStatus((prev) => ({
        ...prev,
        status: isOffline ? "offline" : "error",
        error: msg,
      }));
    }
  }, []);

  const scheduleAutoPush = useCallback(() => {
    if (!driveConnectedRef.current) return;
    if (autoPushTimerRef.current !== null) {
      window.clearTimeout(autoPushTimerRef.current);
    }
    autoPushTimerRef.current = window.setTimeout(() => {
      autoPushTimerRef.current = null;
      if (driveConnectedRef.current) {
        void triggerDriveSync("auto");
      }
    }, 1500);
  }, [triggerDriveSync]);

  useEffect(() => {
    return () => {
      if (autoPushTimerRef.current !== null) {
        window.clearTimeout(autoPushTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    api.getAppData().then((data) => {
      setAppData(data);
      if (data.series.length > 0) {
        setSelectedSeriesId(data.series[0].id);
      }
    });
    api
      .getDriveSyncState()
      .then((state) => {
        if (state?.last_synced_at_ms) {
          setDriveSyncStatus((prev) =>
            prev.status === "idle"
              ? { ...prev, lastSyncedAtMs: state.last_synced_at_ms }
              : prev
          );
        }
      })
      .catch(() => {});
    api
      .getYoutubeStatus()
      .then((status) => {
        setYoutubeStatus(status);
        if (status?.connected) {
          void refreshYoutubePlaylists();
        }
        if (status?.drive_connected) {
          void triggerDriveSync("auto");
        } else if (status?.offline) {
          setDriveSyncStatus((prev) => ({
            ...prev,
            status: "offline",
            error: status.drive_error || status.error,
          }));
        } else if (status?.drive_needs_reconnect) {
          setDriveSyncStatus((prev) => ({
            ...prev,
            status: "needs_reconnect",
            error: status.drive_error,
          }));
        }
      })
      .catch(() => {
        setYoutubeStatus({
          has_client_secret: false,
          connected: false,
          drive_connected: false,
          drive_needs_reconnect: false,
        });
      });
  }, [refreshYoutubePlaylists, triggerDriveSync]);

  const anyBusy = transcribeBusy || audioBusy || youtubeUploadBusy;
  const transcribeDone = !transcribeBusy && segments.length > 0;
  const audioDone = !audioBusy && audioResult !== null;
  const processDone = transcribeDone && audioDone;
  const seoDone = seoResult !== null;
  const thumbDone = thumbnails.length > 0;
  const youtubeDone = youtubeResult !== null;
  const anyModalOpen = seriesModal.open || settingsModal.open || contextModalOpen;

  const activeSeries = appData?.series.find((s) => s.id === selectedSeriesId) ?? null;
  const mediaFileName = mediaInfo
    ? mediaInfo.path.split(/[\\/]/).pop() ?? mediaInfo.path
    : null;

  const triggerPendingProcessing = useCallback(
    (targetPath: string, needsTranscribe: boolean, needsAudio: boolean) => {
      if (needsTranscribe && needsAudio) {
        pendingAutoAudioPathRef.current = targetPath;
        setAutoTranscribeToken(++tokenCounterRef.current);
        setAutoAudioToken(0);
      } else if (needsTranscribe) {
        pendingAutoAudioPathRef.current = null;
        setAutoTranscribeToken(++tokenCounterRef.current);
        setAutoAudioToken(0);
      } else if (needsAudio) {
        pendingAutoAudioPathRef.current = null;
        setAutoTranscribeToken(0);
        setAutoAudioToken(++tokenCounterRef.current);
      } else {
        pendingAutoAudioPathRef.current = null;
        setAutoTranscribeToken(0);
        setAutoAudioToken(0);
      }
    },
    []
  );

  const handleStartEpisode = useCallback(
    (prepared: PreparedEpisode) => {
      setSelectedSeriesId(prepared.seriesId);
      setEpisodeNumber(prepared.episodeNumber);
      setSegments(prepared.segments);
      setSeoResult(prepared.seoResult);
      setExtractedFrames(prepared.extractedFrames);
      setThumbnails(prepared.thumbnails);
      setAudioResult(prepared.audioResult);
      setYoutubeResult(prepared.youtubeResult);
      setRequestedMomentIdx(null);
      setMediaInfo(prepared.mediaInfo);

      const needsTranscribe = prepared.segments.length === 0;
      const needsAudio = prepared.audioResult === null;

      if (needsTranscribe || needsAudio) {
        setActiveStep("process");
        triggerPendingProcessing(prepared.mediaInfo.path, needsTranscribe, needsAudio);
      } else {
        triggerPendingProcessing(prepared.mediaInfo.path, false, false);
        setActiveStep(
          !prepared.seoResult
            ? "seo"
            : prepared.thumbnails.length === 0
              ? "thumbnail"
              : "youtube"
        );
      }
    },
    [triggerPendingProcessing]
  );

  const handleWavExtracted = useCallback((extractedMediaPath: string) => {
    if (pendingAutoAudioPathRef.current === extractedMediaPath) {
      pendingAutoAudioPathRef.current = null;
      setAutoAudioToken(++tokenCounterRef.current);
    }
  }, []);

  const handleWavExtractAborted = useCallback((abortedMediaPath: string) => {
    if (pendingAutoAudioPathRef.current === abortedMediaPath) {
      pendingAutoAudioPathRef.current = null;
    }
  }, []);

  const handleBackToStart = () => {
    if (anyBusy) return;
    setMediaInfo(null);
    setSegments([]);
    setSeoResult(null);
    setExtractedFrames([]);
    setThumbnails([]);
    setAudioResult(null);
    setYoutubeResult(null);
    setEpisodeNumber(null);
    setRequestedMomentIdx(null);
    pendingAutoAudioPathRef.current = null;
    setAutoTranscribeToken(0);
    setAutoAudioToken(0);
    setActiveStep("process");
  };

  const handleApplyContext = (nextSeriesId: string, nextEp: number | null) => {
    setSelectedSeriesId(nextSeriesId);
    setEpisodeNumber(nextEp);
    if (mediaInfo && seoResult) {
      const nextSeries = appData?.series.find((s) => s.id === nextSeriesId) ?? null;
      const seoDoc = formatSeoText(seoResult, {
        seriesId: nextSeriesId || undefined,
        seriesName: nextSeries?.game_name,
        episodeNumber: nextSeries ? nextEp : null,
      });
      api.saveTextFile(defaultSeoTextPath(mediaInfo.path), seoDoc).catch(() => {});
    }
  };

  const handleGoToThumbnail = (momentIdx?: number) => {
    if (typeof momentIdx === "number") {
      setRequestedMomentIdx(momentIdx);
    }
    setActiveStep("thumbnail");
  };

  if (!appData) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        Carregando Creator Console...
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Barra Superior Unificada (Sem Sidebar) */}
      <header className="shrink-0 border-b border-zinc-800 bg-zinc-900/85 px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Esquerda: Marca ou Contexto do Episódio */}
          <div className="flex min-w-0 items-center gap-2.5">
            {!mediaInfo ? (
              <div className="flex items-center gap-2.5">
                <div className="rounded-lg bg-indigo-600 p-1.5 text-white">
                  <Youtube className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-bold leading-tight text-white">
                    Creator Console
                  </div>
                  <div className="text-[10px] leading-tight text-zinc-400">
                    YouTube Gameplay Studio
                  </div>
                </div>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleBackToStart}
                  disabled={anyBusy}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                  title="Voltar para selecionar outro vídeo"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Início
                </button>

                <div className="flex min-w-0 items-center gap-2">
                  <Film className="h-4 w-4 shrink-0 text-indigo-400" />
                  <span
                    className="max-w-[200px] truncate text-xs font-semibold text-zinc-100 xl:max-w-[280px]"
                    title={mediaInfo.path}
                  >
                    {mediaFileName}
                  </span>
                  <span className="hidden shrink-0 font-mono text-[11px] text-zinc-500 sm:inline">
                    {formatTimestamp(mediaInfo.duration)}
                  </span>
                </div>

                {/* Badge clicável de Série / Ep # */}
                <button
                  type="button"
                  onClick={() => setContextModalOpen(true)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950/90 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-indigo-500"
                  title="Clique para alterar série ou número do episódio"
                >
                  {activeSeries?.cover_path ? (
                    <img
                      src={api.toAssetUrl(activeSeries.cover_path)}
                      alt={activeSeries.game_name}
                      className="h-4 w-4 rounded-xs object-cover"
                    />
                  ) : (
                    <Gamepad2 className="h-3.5 w-3.5 text-indigo-400" />
                  )}
                  <span className="max-w-[140px] truncate">
                    {activeSeries
                      ? `${activeSeries.game_name}${episodeNumber ? ` · Ep #${String(episodeNumber).padStart(2, "0")}` : " · Ep ?"}`
                      : "Vídeo avulso"}
                  </span>
                </button>
              </>
            )}
          </div>

          {/* Centro: Stepper Horizontal de 3 Etapas (quando um vídeo está aberto) */}
          {mediaInfo && (
            <nav
              aria-label="Etapas do episódio"
              className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950/90 p-1"
            >
              {[
                {
                  id: "process" as EpisodeStepId,
                  label: "1. Processamento",
                  icon: Cpu,
                  busy: transcribeBusy || audioBusy,
                  done: processDone,
                  badge: null as string | null,
                },
                {
                  id: "seo" as EpisodeStepId,
                  label: "2. SEO",
                  icon: Sparkles,
                  busy: false,
                  done: seoDone,
                  badge: null as string | null,
                },
                {
                  id: "thumbnail" as EpisodeStepId,
                  label: "3. Thumbnail",
                  icon: ImageIcon,
                  busy: false,
                  done: thumbDone,
                  badge: thumbnails.length > 0 ? String(thumbnails.length) : null,
                },
                {
                  id: "youtube" as EpisodeStepId,
                  label: "4. YouTube",
                  icon: Youtube,
                  busy: youtubeUploadBusy,
                  done: youtubeDone,
                  badge: null as string | null,
                },
              ].map((step) => {
                const Icon = step.icon;
                const active = activeStep === step.id;
                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => setActiveStep(step.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      active
                        ? "bg-indigo-600 text-white shadow-sm"
                        : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100"
                    }`}
                  >
                    {step.busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
                    ) : step.done ? (
                      <CheckCircle2
                        className={`h-3.5 w-3.5 ${
                          active ? "text-emerald-200" : "text-emerald-400"
                        }`}
                      />
                    ) : (
                      <Icon className="h-3.5 w-3.5" />
                    )}
                    <span>{step.label}</span>
                    {step.badge && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                          active
                            ? "bg-white/20 text-white"
                            : "bg-emerald-950/70 text-emerald-300"
                        }`}
                      >
                        {step.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Direita: Nuvem, Séries, Configurações e Zoom */}
          <div className="flex shrink-0 items-center gap-1.5">
            {(youtubeStatus?.has_client_secret ||
              youtubeStatus?.connected ||
              youtubeStatus?.drive_connected) && (
              <button
                type="button"
                onClick={() => setSettingsModal({ open: true, tab: "youtube" })}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                  driveSyncStatus.status === "syncing"
                    ? "border-indigo-500/50 bg-indigo-950/40 text-indigo-300"
                    : driveSyncStatus.status === "error" ||
                        driveSyncStatus.status === "needs_reconnect" ||
                        youtubeStatus?.token_expired
                      ? "border-amber-500/50 bg-amber-950/30 text-amber-300"
                      : driveSyncStatus.status === "offline"
                        ? "border-zinc-700 bg-zinc-800/70 text-zinc-400"
                        : youtubeStatus?.drive_connected
                          ? "border-emerald-700/50 bg-emerald-950/30 text-emerald-300 hover:bg-emerald-950/50"
                          : "border-zinc-700/80 bg-zinc-800/70 text-zinc-400 hover:bg-zinc-700"
                }`}
                title={
                  driveSyncStatus.status === "syncing"
                    ? "Sincronizando dados com o Google Drive..."
                    : driveSyncStatus.error ||
                      driveSyncStatus.lastMessage ||
                      (youtubeStatus?.drive_connected
                        ? "Backup em nuvem ativo (pasta oculta do Google Drive)"
                        : "Configurar backup no Google Drive")
                }
              >
                {driveSyncStatus.status === "syncing" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : driveSyncStatus.status === "offline" ||
                  !youtubeStatus?.drive_connected ? (
                  <CloudOff className="h-3.5 w-3.5" />
                ) : (
                  <Cloud className="h-3.5 w-3.5" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => setSeriesModal({ open: true, mode: "list" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-800/70 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
              title="Gerenciar séries"
            >
              <Gamepad2 className="h-3.5 w-3.5 text-indigo-400" />
              <span className="hidden md:inline">Séries</span>
            </button>

            <button
              type="button"
              onClick={() => setSettingsModal({ open: true, tab: "general" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-800/70 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
              title="Configurações globais"
            >
              <Settings className="h-3.5 w-3.5 text-zinc-300" />
              <span className="hidden md:inline">Configurações</span>
            </button>

            <div className="ml-1 flex items-center rounded-lg border border-zinc-800 bg-zinc-950/80 px-1 py-0.5">
              <button
                type="button"
                onClick={() => setZoom((z) => clampZoom(z - 0.1))}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                title="Diminuir zoom (Ctrl -)"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1.0)}
                className="px-1.5 font-mono text-[11px] text-zinc-300 hover:text-white"
                title="Resetar zoom para 100% (Ctrl 0)"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => clampZoom(z + 0.1))}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                title="Aumentar zoom (Ctrl +)"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Tela Inicial: Novo Vídeo */}
      {!mediaInfo && (
        <NewEpisodeSetup
          series={appData.series}
          selectedSeriesId={selectedSeriesId}
          onSelectedSeriesIdChange={setSelectedSeriesId}
          onOpenSeriesModal={(mode) => setSeriesModal({ open: true, mode })}
          onStartEpisode={handleStartEpisode}
          disableDragDrop={anyModalOpen}
          youtubeConnected={Boolean(youtubeStatus?.connected)}
        />
      )}

      {/* Workspace do Episódio: 3 Etapas montadas em background */}
      {mediaInfo && (
        <main className="flex-1 overflow-y-auto p-5">
          {/* Etapa 1: Processamento (Transcrição + Masterização de Áudio) */}
          <div className={activeStep === "process" ? "space-y-4" : "hidden"}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-white">Processamento do Vídeo</h2>
                <p className="text-xs text-zinc-400">
                  Transcrição e masterização de áudio rodam em paralelo seguro (a masterização
                  inicia logo após extrair o áudio).
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {(!transcribeDone || !audioDone) && !anyBusy && (
                  <button
                    type="button"
                    onClick={() =>
                      triggerPendingProcessing(mediaInfo.path, !transcribeDone, !audioDone)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/70 bg-emerald-600/20 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-600/30"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Processar pendentes
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setActiveStep("seo")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                    transcribeDone
                      ? "bg-indigo-600 text-white hover:bg-indigo-500"
                      : "border border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                  }`}
                >
                  <span>Ir para SEO</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-2">
              <TranscribePage
                settings={appData.settings}
                series={appData.series}
                selectedSeriesId={selectedSeriesId}
                mediaInfo={mediaInfo}
                segments={segments}
                onSegmentsChange={setSegments}
                onBusyChange={setTranscribeBusy}
                autoStartToken={autoTranscribeToken}
                onWavExtracted={handleWavExtracted}
                onWavExtractAborted={handleWavExtractAborted}
              />

              <AudioMasterPage
                settings={appData.settings}
                mediaInfo={mediaInfo}
                audioResult={audioResult}
                onAudioResultChange={setAudioResult}
                onBusyChange={setAudioBusy}
                autoStartToken={autoAudioToken}
              />
            </div>
          </div>

          {/* Etapa 2: SEO do YouTube */}
          <div className={activeStep === "seo" ? "space-y-4" : "hidden"}>
            <YoutubeSeoPage
              settings={appData.settings}
              series={appData.series}
              selectedSeriesId={selectedSeriesId}
              episodeNumber={activeSeries ? episodeNumber : 0}
              segments={segments}
              transcribeBusy={transcribeBusy}
              seoResult={seoResult}
              onSeoResult={(res) => {
                setSeoResult(res);
                const seoDoc = formatSeoText(res, {
                  seriesId: selectedSeriesId || undefined,
                  seriesName: activeSeries?.game_name,
                  episodeNumber: activeSeries ? episodeNumber : null,
                });
                api.saveTextFile(defaultSeoTextPath(mediaInfo.path), seoDoc).catch(() => {});
              }}
              onOpenContextModal={() => setContextModalOpen(true)}
              onOpenPromptsSettings={() =>
                setSettingsModal({ open: true, tab: "prompts" })
              }
              onGoToThumbnail={handleGoToThumbnail}
            />
          </div>

          {/* Etapa 3: Thumbnail */}
          <div className={activeStep === "thumbnail" ? "space-y-4" : "hidden"}>
            <ThumbnailPage
              settings={appData.settings}
              faceRefs={appData.face_refs ?? []}
              onFaceRefsUpdated={(face_refs) => {
                setAppData({ ...appData, face_refs });
                scheduleAutoPush();
              }}
              series={appData.series}
              selectedSeriesId={selectedSeriesId}
              episodeNumber={activeSeries ? (episodeNumber ?? 0) : 0}
              mediaInfo={mediaInfo}
              seoResult={seoResult}
              frames={extractedFrames}
              onFramesChange={setExtractedFrames}
              thumbnails={thumbnails}
              onThumbnailsChange={setThumbnails}
              onGoToSeo={() => setActiveStep("seo")}
              onGoToYoutube={() => setActiveStep("youtube")}
              requestedMomentIndex={requestedMomentIdx}
              onConsumeRequestedMoment={() => setRequestedMomentIdx(null)}
            />
          </div>

          {/* Etapa 4: Publicar no YouTube */}
          <div className={activeStep === "youtube" ? "space-y-4" : "hidden"}>
            <YoutubeUploadPage
              mediaInfo={mediaInfo}
              series={appData.series}
              selectedSeriesId={selectedSeriesId}
              audioResult={audioResult}
              seoResult={seoResult}
              thumbnails={thumbnails}
              youtubeStatus={youtubeStatus}
              playlists={youtubePlaylists}
              loadingPlaylists={loadingPlaylists}
              onRefreshPlaylists={() => void refreshYoutubePlaylists()}
              onOpenYoutubeSettings={() =>
                setSettingsModal({ open: true, tab: "youtube" })
              }
              onGoToSeo={() => setActiveStep("seo")}
              youtubeResult={youtubeResult}
              onYoutubeResultChange={(res) => {
                setYoutubeResult(res);
                if (res) {
                  api
                    .saveTextFile(
                      defaultYoutubeResultPath(mediaInfo.path),
                      JSON.stringify(res, null, 2)
                    )
                    .catch(() => {});
                }
              }}
              onBusyChange={setYoutubeUploadBusy}
            />
          </div>
        </main>
      )}

      {/* Modais Globais */}
      <SeriesModal
        open={seriesModal.open}
        initialMode={seriesModal.mode}
        onClose={() => setSeriesModal((s) => ({ ...s, open: false }))}
        series={appData.series}
        selectedSeriesId={selectedSeriesId}
        onUpdated={(series) => {
          setAppData({ ...appData, series });
          if (selectedSeriesId && !series.some((s) => s.id === selectedSeriesId)) {
            setSelectedSeriesId("");
          }
          scheduleAutoPush();
        }}
        onSelectSeries={(profile) => {
          setSelectedSeriesId(profile.id);
        }}
        youtubeConnected={Boolean(youtubeStatus?.connected)}
        playlists={youtubePlaylists}
        loadingPlaylists={loadingPlaylists}
        onRefreshPlaylists={() => void refreshYoutubePlaylists()}
        onPlaylistCreated={(playlist) =>
          setYoutubePlaylists((prev) => [
            playlist,
            ...prev.filter((p) => p.id !== playlist.id),
          ])
        }
      />

      <SettingsModal
        open={settingsModal.open}
        initialTab={settingsModal.tab}
        onClose={() => setSettingsModal((s) => ({ ...s, open: false }))}
        settings={appData.settings}
        faceRefs={appData.face_refs ?? []}
        onSaved={(settings) => {
          setAppData({ ...appData, settings });
          scheduleAutoPush();
        }}
        onFaceRefsUpdated={(face_refs) => {
          setAppData({ ...appData, face_refs });
          scheduleAutoPush();
        }}
        youtubeStatus={youtubeStatus}
        onYoutubeStatusChange={(status) => {
          setYoutubeStatus(status);
          if (status.connected) {
            void refreshYoutubePlaylists();
          } else {
            setYoutubePlaylists([]);
          }
          if (status.drive_connected) {
            void triggerDriveSync("auto");
          } else if (!status.has_client_secret || (!status.connected && !status.token_expired && !status.offline)) {
            setDriveSyncStatus({ status: "idle" });
          } else if (status.offline) {
            setDriveSyncStatus((prev) => ({
              ...prev,
              status: "offline",
              error: status.drive_error || status.error,
            }));
          } else if (status.drive_needs_reconnect) {
            setDriveSyncStatus((prev) => ({
              ...prev,
              status: "needs_reconnect",
              error: status.drive_error,
            }));
          }
        }}
        driveSyncStatus={driveSyncStatus}
        onSyncDrive={() => void triggerDriveSync("auto")}
      />

      <EpisodeContextModal
        open={contextModalOpen}
        onClose={() => setContextModalOpen(false)}
        series={appData.series}
        selectedSeriesId={selectedSeriesId}
        episodeNumber={episodeNumber}
        onApply={handleApplyContext}
        onManageSeries={() => setSeriesModal({ open: true, mode: "list" })}
      />
    </div>
  );
}
