import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowLeft,
  Clapperboard,
  Film,
  FolderOpen,
  Loader2,
  Settings,
  Youtube,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  api,
  defaultEpisodeStatePath,
  defaultSeoTextPath,
  defaultTranscriptPath,
  formatTimestamp,
  parseTranscriptText,
} from "./lib/tauri";
import { AudioMasterPage } from "./pages/AudioMasterPage";
import { SeriesPage } from "./pages/SeriesPage";
import { SettingsPage } from "./pages/SettingsPage";
import { ThumbnailPage } from "./pages/ThumbnailPage";
import { TranscribePage } from "./pages/TranscribePage";
import { YoutubeSeoPage } from "./pages/YoutubeSeoPage";
import type {
  AppData,
  AudioMasterResult,
  EpisodeProjectState,
  ExtractedFrame,
  MediaInfo,
  StripFrame,
  TabId,
  ThumbnailResult,
  TranscriptSegment,
  YoutubeSeoResult,
} from "./types";

const NAV_ITEMS: { id: TabId; label: string; icon: typeof Clapperboard }[] = [
  { id: "episode", label: "Episódio", icon: Clapperboard },
  { id: "settings", label: "Configurações", icon: Settings },
];

export default function App() {
  const [tab, setTab] = useState<TabId>("episode");
  const [appData, setAppData] = useState<AppData | null>(null);
  const [selectedSeriesId, setSelectedSeriesId] = useState("");
  const [episodeNumber, setEpisodeNumber] = useState(1);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [seoResult, setSeoResult] = useState<YoutubeSeoResult | null>(null);
  const [extractedFrames, setExtractedFrames] = useState<ExtractedFrame[]>([]);
  const [stripFrames, setStripFrames] = useState<StripFrame[]>([]);
  const [thumbnails, setThumbnails] = useState<ThumbnailResult[]>([]);
  const [audioResult, setAudioResult] = useState<AudioMasterResult | null>(null);
  const [transcribeBusy, setTranscribeBusy] = useState(false);
  const [audioBusy, setAudioBusy] = useState(false);
  const [autoTranscribeToken, setAutoTranscribeToken] = useState(0);
  const [autoAudioToken, setAutoAudioToken] = useState(0);
  const pendingAutoAudioPathRef = useRef<string | null>(null);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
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
        // Fallback caso rode fora do Tauri (browser puro)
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

  const anyBusy = transcribeBusy || audioBusy;

  // Persiste automaticamente todo o estado do episódio atual ao lado do vídeo (.json)
  useEffect(() => {
    if (!mediaInfo || transcribeBusy) return;
    const statePath = defaultEpisodeStatePath(mediaInfo.path);
    const payload: EpisodeProjectState = {
      version: 1,
      media_path: mediaInfo.path,
      series_id: selectedSeriesId || undefined,
      episode_number: episodeNumber,
      segments,
      seo_result: seoResult,
      extracted_frames: extractedFrames,
      strip_frames: stripFrames,
      thumbnails,
      audio_result: audioResult,
    };
    // Só salva se houver algum trabalho realizado ou série vinculada
    if (
      segments.length > 0 ||
      seoResult !== null ||
      extractedFrames.length > 0 ||
      stripFrames.length > 0 ||
      thumbnails.length > 0 ||
      audioResult !== null
    ) {
      api.saveTextFile(statePath, JSON.stringify(payload, null, 2)).catch(() => {
        // silencioso se falhar escrita temporária
      });
    }
  }, [
    mediaInfo,
    selectedSeriesId,
    episodeNumber,
    segments,
    seoResult,
    extractedFrames,
    stripFrames,
    thumbnails,
    audioResult,
    transcribeBusy,
  ]);

  const handleSelectGlobalVideo = async () => {
    if (anyBusy) return;
    const filePath = await api.pickVideoFile();
    if (!filePath) return;
    setLoadingMedia(true);
    setMediaError(null);
    try {
      // Organiza automaticamente arquivos soltos antigos deste vídeo em <stem>_creator/
      await api.organizeEpisodeFiles(filePath).catch(() => 0);

      const info = await api.probeMedia(filePath);

      let loadedSegments: TranscriptSegment[] = [];
      let loadedSeo: YoutubeSeoResult | null = null;
      let loadedFrames: ExtractedFrame[] = [];
      let loadedStrip: StripFrame[] = [];
      let loadedThumbs: ThumbnailResult[] = [];
      let loadedAudio: AudioMasterResult | null = null;

      // 1. Tenta carregar o estado completo salvo anteriormente (_creator_state.json)
      try {
        const rawState = await api.readTextFile(defaultEpisodeStatePath(filePath));
        const parsedState = JSON.parse(rawState) as Partial<EpisodeProjectState>;
        if (Array.isArray(parsedState.segments)) loadedSegments = parsedState.segments;
        if (parsedState.seo_result) loadedSeo = parsedState.seo_result;
        if (Array.isArray(parsedState.extracted_frames)) loadedFrames = parsedState.extracted_frames;
        if (Array.isArray(parsedState.strip_frames)) loadedStrip = parsedState.strip_frames;
        if (Array.isArray(parsedState.thumbnails)) loadedThumbs = parsedState.thumbnails;
        if (parsedState.audio_result) loadedAudio = parsedState.audio_result;
        if (parsedState.series_id && appData?.series.some((s) => s.id === parsedState.series_id)) {
          setSelectedSeriesId(parsedState.series_id);
        }
        if (typeof parsedState.episode_number === "number" && parsedState.episode_number >= 1) {
          setEpisodeNumber(parsedState.episode_number);
        }
      } catch {
        // Sem arquivo de estado ainda; verifica se existe .txt de transcrição
      }

      // 2. Fallback para .txt de transcrição caso ainda não exista no JSON
      if (loadedSegments.length === 0) {
        const micTrack = appData?.settings.default_mic_track ?? 3;
        const candidates = [
          defaultTranscriptPath(filePath),
          filePath.replace(/\.[^.]+$/, `_track${micTrack}.txt`),
          filePath.replace(/\.[^.]+$/, "_track3.txt"),
          filePath.replace(/\.[^.]+$/, "_track2.txt"),
          filePath.replace(/\.[^.]+$/, "_track1.txt"),
        ];

        for (const candidate of Array.from(new Set(candidates))) {
          try {
            const existingText = await api.readTextFile(candidate);
            const parsed = parseTranscriptText(existingText);
            if (parsed.length > 0) {
              loadedSegments = parsed;
              break;
            }
          } catch {
            // arquivo não existe, tenta o próximo padrão
          }
        }
      }

      setSegments(loadedSegments);
      setSeoResult(loadedSeo);
      setExtractedFrames(loadedFrames);
      setStripFrames(loadedStrip);
      setThumbnails(loadedThumbs);
      setAudioResult(loadedAudio);
      setMediaInfo(info);
      pendingAutoAudioPathRef.current = null;
    } catch (err) {
      setMediaError(String(err));
    } finally {
      setLoadingMedia(false);
    }
  };

  const handleWavExtracted = useCallback((extractedMediaPath: string) => {
    if (pendingAutoAudioPathRef.current === extractedMediaPath) {
      pendingAutoAudioPathRef.current = null;
      setAutoAudioToken((t) => t + 1);
    }
  }, []);

  const handleBackToStart = () => {
    if (anyBusy) return;
    setMediaInfo(null);
    setSegments([]);
    setSeoResult(null);
    setExtractedFrames([]);
    setStripFrames([]);
    setThumbnails([]);
    setAudioResult(null);
    setMediaError(null);
    pendingAutoAudioPathRef.current = null;
  };

  const activeSeries = appData?.series.find((s) => s.id === selectedSeriesId) ?? null;

  const mediaFileName = mediaInfo
    ? mediaInfo.path.split(/[\\/]/).pop() ?? mediaInfo.path
    : null;

  useEffect(() => {
    api.getAppData().then((data) => {
      setAppData(data);
      if (data.series.length > 0) {
        setSelectedSeriesId(data.series[0].id);
        setEpisodeNumber(data.series[0].last_episode + 1);
      }
    });
  }, []);

  if (!appData) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        Carregando Creator Console...
      </div>
    );
  }

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Sidebar minimalista: Episódio | Séries | Configurações */}
      <aside className="w-56 shrink-0 border-r border-zinc-800 bg-zinc-900/60 flex flex-col">
        <div className="flex items-center gap-2.5 border-b border-zinc-800 px-5 py-4">
          <div className="rounded-lg bg-indigo-600 p-1.5 text-white">
            <Youtube className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-white leading-tight">Creator Console</div>
            <div className="text-[11px] text-zinc-400">YouTube Gameplay Studio</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4" />
                  {item.label}
                </span>
                {item.id === "episode" && anyBusy && (
                  <span
                    className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse"
                    title="Processamento em andamento"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-zinc-800 px-3 py-3 space-y-2">
          <div className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 px-2 py-1">
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z - 0.1))}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              title="Diminuir zoom (Ctrl -)"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1.0)}
              className="px-2 text-xs font-mono text-zinc-300 hover:text-white"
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
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="px-1 text-[11px] text-zinc-500">
            v1.0 · Tauri 2 + React + Python GPU
          </div>
        </div>
      </aside>

      {/* Conteúdo principal */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Aba EPISÓDIO (Tela inicial de Série + Vídeo -> Painel horizontal das 4 etapas) */}
        <div className={tab === "episode" ? "flex-1 flex flex-col overflow-hidden" : "hidden"}>
          {/* Tela Inicial Minimalista (quando nenhum vídeo está selecionado ainda) */}
          {!mediaInfo && (
            <main className="flex-1 overflow-y-auto p-6">
              <div className="mx-auto max-w-2xl space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h1 className="text-xl font-bold text-white">Novo Vídeo</h1>

                  <div className="flex items-center gap-2.5">
                    {activeSeries && (
                      <div className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs">
                        <span className="text-zinc-400">Ep #</span>
                        <input
                          type="number"
                          min={1}
                          value={episodeNumber}
                          onChange={(e) => setEpisodeNumber(Number(e.target.value) || 1)}
                          className="w-12 bg-transparent font-semibold text-white focus:outline-none"
                        />
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={handleSelectGlobalVideo}
                      disabled={loadingMedia}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      {loadingMedia ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FolderOpen className="w-4 h-4" />
                      )}
                      Selecionar Vídeo (.mkv)
                    </button>
                  </div>
                </div>

                {mediaError && (
                  <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3.5 py-2 text-xs text-rose-300">
                    Erro ao ler vídeo: {mediaError}
                  </div>
                )}

                <SeriesPage
                  compact
                  series={appData.series}
                  selectedSeriesId={selectedSeriesId}
                  onSelectSeries={(profile) => {
                    if (profile) {
                      setSelectedSeriesId(profile.id);
                      setEpisodeNumber(profile.last_episode + 1);
                    } else {
                      setSelectedSeriesId("");
                    }
                  }}
                  onUpdated={(series) => setAppData({ ...appData, series })}
                />
              </div>
            </main>
          )}

          {/* Barra superior limpa quando o vídeo está aberto */}
          {mediaInfo && (
            <header className="shrink-0 border-b border-zinc-800 bg-zinc-900/80 px-5 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={handleBackToStart}
                    disabled={anyBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50 shrink-0"
                    title="Voltar para selecionar outro vídeo ou série"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Início
                  </button>

                  <div className="min-w-0 flex items-center gap-2">
                    <Film className="w-4 h-4 text-indigo-400 shrink-0" />
                    <span
                      className="truncate text-sm font-semibold text-zinc-100"
                      title={mediaInfo.path}
                    >
                      {mediaFileName}
                    </span>
                    <span className="text-xs font-mono text-zinc-500 shrink-0">
                      {formatTimestamp(mediaInfo.duration)}
                    </span>
                  </div>
                </div>

                {/* Série (com capa se houver) e Episódio */}
                <div className="flex items-center gap-2 shrink-0">
                  {activeSeries?.cover_path && (
                    <img
                      src={api.toAssetUrl(activeSeries.cover_path)}
                      alt={activeSeries.game_name}
                      className="h-7 w-7 rounded-md border border-zinc-700 object-cover"
                    />
                  )}
                  <select
                    value={selectedSeriesId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedSeriesId(id);
                      const found = appData.series.find((s) => s.id === id);
                      if (found) setEpisodeNumber(found.last_episode + 1);
                    }}
                    className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-100"
                  >
                    <option value="">Sem série</option>
                    {appData.series.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.game_name}
                      </option>
                    ))}
                  </select>

                  {activeSeries && (
                    <div className="flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs">
                      <span className="text-zinc-400">Ep #</span>
                      <input
                        type="number"
                        min={1}
                        value={episodeNumber}
                        onChange={(e) => setEpisodeNumber(Number(e.target.value) || 1)}
                        className="w-11 bg-transparent font-semibold text-white focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              </div>

              {mediaError && (
                <div className="mt-1.5 text-xs text-rose-400">Erro ao ler vídeo: {mediaError}</div>
              )}
            </header>
          )}

          {/* Painel único em faixas horizontais de largura total (zero espaço desperdiçado) */}
          <main className={mediaInfo ? "flex-1 overflow-y-auto p-5" : "hidden"}>
            <div className="w-full space-y-5">
              {/* Faixa 1: Processamento automático lado a lado (Transcrição + Áudio) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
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

              {/* Faixa 2: SEO + Thumbnail ocupando 100% da largura da tela */}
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
                  if (mediaInfo) {
                    const seoDoc = [
                      "=== TÍTULOS ===",
                      ...res.titles.map((t, i) => `${i + 1}. ${t}`),
                      "",
                      "=== DESCRIÇÃO ===",
                      res.description,
                      "",
                      "=== TAGS ===",
                      res.tags_csv,
                    ].join("\n");
                    api.saveTextFile(defaultSeoTextPath(mediaInfo.path), seoDoc).catch(() => {});
                  }
                }}
                thumbnailSection={
                  <ThumbnailPage
                    embedded
                    settings={appData.settings}
                    faceRefs={appData.face_refs ?? []}
                    onGoToSettings={() => setTab("settings")}
                    series={appData.series}
                    selectedSeriesId={selectedSeriesId}
                    episodeNumber={activeSeries ? episodeNumber : 0}
                    mediaInfo={mediaInfo}
                    seoResult={seoResult}
                    frames={extractedFrames}
                    onFramesChange={setExtractedFrames}
                    stripFrames={stripFrames}
                    onStripFramesChange={setStripFrames}
                    thumbnails={thumbnails}
                    onThumbnailsChange={setThumbnails}
                  />
                }
              />
            </div>
          </main>
        </div>

        {/* Aba CONFIGURAÇÕES */}
        <main className={tab === "settings" ? "flex-1 overflow-y-auto p-6" : "hidden"}>
          <SettingsPage
            settings={appData.settings}
            faceRefs={appData.face_refs ?? []}
            onSaved={(settings) => setAppData({ ...appData, settings })}
            onFaceRefsUpdated={(face_refs) => setAppData({ ...appData, face_refs })}
          />
        </main>
      </div>
    </div>
  );
}
