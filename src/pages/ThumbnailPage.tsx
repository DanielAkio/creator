import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Pause,
  Play,
  Settings,
  SlidersHorizontal,
  Sparkles,
  UserCircle2,
} from "lucide-react";
import { api, defaultThumbnailPath, formatTimestamp } from "../lib/tauri";
import type {
  AppSettings,
  ExtractedFrame,
  MediaInfo,
  SeriesProfile,
  StripFrame,
  ThumbnailResult,
  YoutubeSeoResult,
} from "../types";

interface Props {
  settings: AppSettings;
  faceRefs: string[];
  onGoToSettings: () => void;
  series: SeriesProfile[];
  selectedSeriesId: string;
  episodeNumber: number;
  mediaInfo: MediaInfo | null;
  seoResult: YoutubeSeoResult | null;
  frames: ExtractedFrame[];
  onFramesChange: (frames: ExtractedFrame[]) => void;
  stripFrames: StripFrame[];
  onStripFramesChange: (frames: StripFrame[]) => void;
  thumbnails: ThumbnailResult[];
  onThumbnailsChange: (thumbs: ThumbnailResult[]) => void;
  embedded?: boolean;
}

const EXPRESSION_PRESETS = [
  "chocado e boquiaberto",
  "rindo muito",
  "tenso e focado",
  "assustado",
  "comemorando vitória",
];

function formatPreciseTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const whole = Math.floor(clamped);
  const tenths = Math.floor((clamped - whole) * 10);
  return `${formatTimestamp(whole)}.${tenths}s`;
}

export function ThumbnailPage({
  settings,
  faceRefs,
  onGoToSettings,
  series,
  selectedSeriesId,
  episodeNumber,
  mediaInfo,
  seoResult,
  frames,
  onFramesChange,
  thumbnails,
  onThumbnailsChange,
  embedded = false,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [showOptions, setShowOptions] = useState(false);

  const selectedFrame = frames[0] ?? null;

  const [expression, setExpression] = useState(
    seoResult?.highlight_moments?.[0]?.recommended_expression ?? "chocado e boquiaberto"
  );
  const [extraStyle, setExtraStyle] = useState("");

  const [generating, setGenerating] = useState(false);
  const [activeGenerated, setActiveGenerated] = useState<ThumbnailResult | null>(
    thumbnails[0] ?? null
  );
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const activeSeries = series.find((s) => s.id === selectedSeriesId) ?? null;

  useEffect(() => {
    setActiveGenerated(thumbnails[0] ?? null);
  }, [thumbnails]);

  useEffect(() => {
    setVideoError(false);
    setIsPlaying(false);
    setCurrentTime(0);
    setVideoDuration(mediaInfo?.duration ?? 0);
    setSavedMsg(null);
    setError(null);
  }, [mediaInfo?.path, mediaInfo?.duration]);

  useEffect(() => {
    if (seoResult?.highlight_moments?.[0]?.recommended_expression) {
      setExpression(seoResult.highlight_moments[0].recommended_expression);
    }
  }, [seoResult]);

  const seekTo = (sec: number) => {
    const maxD = videoDuration || mediaInfo?.duration || 0;
    const target = Math.max(0, maxD > 0 ? Math.min(maxD, sec) : sec);
    setCurrentTime(target);
    if (videoRef.current) {
      videoRef.current.currentTime = target;
    }
  };

  const togglePlay = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  };

  const stepFrame = (deltaSec: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.pause();
    seekTo(vid.currentTime + deltaSec);
  };

  const handleJumpToMoment = (moment: {
    timestamp_seconds: number;
    recommended_expression: string;
  }) => {
    setShowOptions(true);
    if (moment.recommended_expression) setExpression(moment.recommended_expression);
    requestAnimationFrame(() => {
      if (videoRef.current) videoRef.current.pause();
      seekTo(moment.timestamp_seconds);
    });
  };

  const handleCaptureCurrentFrame = async () => {
    if (!mediaInfo) return;
    const vid = videoRef.current;
    setCapturing(true);
    setError(null);
    try {
      let savedPath: string;
      const ts = vid ? vid.currentTime : currentTime;

      if (vid && vid.videoWidth > 0 && vid.videoHeight > 0 && !videoError) {
        const canvas = document.createElement("canvas");
        canvas.width = vid.videoWidth;
        canvas.height = vid.videoHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas 2D indisponível.");
        ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);

        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", 0.95)
        );
        if (!blob) throw new Error("Falha ao codificar frame do vídeo.");
        const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
        savedPath = await api.saveFrameBytes(mediaInfo.path, ts, bytes);
      } else {
        savedPath = await api.extractVideoFrame(mediaInfo.path, ts);
      }

      const item: ExtractedFrame = {
        id: `selected-${Date.now()}`,
        path: savedPath,
        label: `Frame (${formatPreciseTimestamp(ts)})`,
        timestampSec: ts,
      };
      onFramesChange([item]);
    } catch (err) {
      setError(`Erro ao capturar frame: ${String(err)}`);
    } finally {
      setCapturing(false);
    }
  };

  const handleImportManualBackground = async () => {
    const picked = await api.pickImageFiles(false);
    if (!picked[0]) return;
    const item: ExtractedFrame = {
      id: `import-${Date.now()}`,
      path: picked[0],
      label: "Print manual",
    };
    onFramesChange([item]);
  };

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    setSavedMsg(null);
    try {
      const nextIndex = thumbnails.length + 1;
      const persistentOut = mediaInfo
        ? defaultThumbnailPath(mediaInfo.path, nextIndex)
        : null;
      const res = await api.generateThumbnail({
        model: settings.gemini_image_model || "gemini-nano-banana-3",
        output_path: persistentOut,
        game_name: activeSeries?.game_name || "Gameplay",
        episode_number: episodeNumber,
        thumb_text: "",
        expression: expression.trim() || "surpreso",
        face_ref_paths: faceRefs,
        game_frame_path: selectedFrame?.path ?? null,
        extra_style: extraStyle.trim() || null,
      });
      const updated = [res, ...thumbnails];
      onThumbnailsChange(updated);
      setActiveGenerated(res);
      if (persistentOut) {
        setSavedMsg(`Salva automaticamente em ${res.path.split(/[\\/]/).pop()}`);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveThumbnail = async () => {
    if (!activeGenerated) return;
    const suffix = episodeNumber > 0 ? `_thumb_ep${episodeNumber}.jpg` : `_thumb.jpg`;
    const defaultName = mediaInfo
      ? mediaInfo.path.replace(/\.[^.]+$/, suffix)
      : episodeNumber > 0
        ? `thumbnail_ep${episodeNumber}.jpg`
        : `thumbnail.jpg`;
    const dest = await api.pickSaveImage(defaultName);
    if (!dest) return;
    await api.copyFile(activeGenerated.path, dest);
    setSavedMsg(`Cópia salva em: ${dest}`);
  };

  const totalDur = Math.max(1, videoDuration || mediaInfo?.duration || 1);
  const seoReady = seoResult !== null;
  const isDone = !generating && thumbnails.length > 0;
  const progressPct = generating ? 65 : isDone ? 100 : 0;
  const statusText = generating
    ? "Gerando thumbnail 1280×720 no Nano Banana..."
    : !seoReady
      ? "Bloqueado: finalize o SEO primeiro para selecionar 1 dos 3 momentos."
      : isDone
        ? episodeNumber > 0
          ? `${thumbnails.length} variação(ões) · Selo #${String(episodeNumber).padStart(2, "0")}`
          : `${thumbnails.length} variação(ões) · Sem selo de episódio`
        : selectedFrame
          ? `Frame pronto (${selectedFrame.label}). Clique em Gerar.`
          : "Escolha 1 dos 3 momentos sugeridos abaixo e clique em Gerar.";

  return (
    <section
      className={
        embedded
          ? "flex flex-col rounded-xl border border-zinc-800/90 bg-zinc-950/60 p-4 space-y-3"
          : "flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3"
      }
    >
      {/* Cabeçalho Minimalista: Título + Opções + Ação */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ImageIcon className="w-4 h-4 text-fuchsia-400 shrink-0" />
          <h3 className="text-sm font-bold text-white truncate">
            {embedded ? "Thumbnail" : "4. Thumbnail"}
          </h3>
          {isDone && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {seoReady && (
            <button
              type="button"
              onClick={() => setShowOptions((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800/80 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
              title="Opções de frame, expressão e estilo"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {showOptions ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          )}

          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating || !seoReady}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {generating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            {generating
              ? "Gerando..."
              : !seoReady
                ? "Aguardando SEO..."
                : isDone
                  ? "Nova variação"
                  : "Gerar"}
          </button>
        </div>
      </div>

      {/* Barra de Progresso */}
      <div className="space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className={`h-full transition-all duration-300 ${
              generating
                ? "bg-indigo-500 animate-pulse"
                : isDone
                  ? "bg-emerald-500"
                  : "bg-indigo-500"
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <p className="text-[11px] text-zinc-400 truncate" title={statusText}>
          {statusText}
        </p>
      </div>

      {/* 3 Momentos Sugeridos pelo SEO (visíveis assim que o SEO termina) */}
      {seoReady && seoResult?.highlight_moments && seoResult.highlight_moments.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-zinc-400">
            Escolha 1 dos 3 momentos sugeridos pelo SEO:
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {seoResult.highlight_moments.map((m, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => handleJumpToMoment(m)}
                className="rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-left hover:border-indigo-500 transition"
              >
                <div className="font-mono text-[10px] font-semibold text-amber-400">
                  {m.timestamp_label}
                </div>
                <div className="text-[10px] text-indigo-300 truncate mt-0.5">
                  {m.recommended_expression}
                </div>
                <div className="text-[10px] text-zinc-400 line-clamp-2 mt-0.5">
                  {m.reason}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Opções Retráteis: Player de Frame, Expressão e Estilo */}
      {seoReady && showOptions && (
          <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-xs">

            {/* Player Mudo para Escolher Frame */}
            {mediaInfo && (
              <div className="space-y-2">
                {!videoError ? (
                  <video
                    ref={videoRef}
                    key={mediaInfo.path}
                    src={api.toAssetUrl(mediaInfo.path)}
                    muted
                    playsInline
                    preload="metadata"
                    crossOrigin="anonymous"
                    onLoadedMetadata={(e) => {
                      const dur = e.currentTarget.duration;
                      if (Number.isFinite(dur) && dur > 0) setVideoDuration(dur);
                    }}
                    onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onError={() => setVideoError(true)}
                    onClick={togglePlay}
                    className="aspect-video w-full rounded border border-zinc-800 bg-black cursor-pointer"
                  />
                ) : (
                  <div className="rounded border border-amber-800/60 bg-amber-950/20 p-2 text-[11px] text-amber-200">
                    Use a barra abaixo e clique em Capturar Frame (FFmpeg).
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] text-indigo-300 w-16 shrink-0">
                    {formatPreciseTimestamp(currentTime)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={totalDur}
                    step={0.05}
                    value={Math.min(currentTime, totalDur)}
                    onChange={(e) => {
                      if (videoRef.current && !videoRef.current.paused) {
                        videoRef.current.pause();
                      }
                      seekTo(Number(e.target.value));
                    }}
                    className="flex-1 accent-indigo-500 cursor-pointer"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    {!videoError && (
                      <button
                        type="button"
                        onClick={togglePlay}
                        className="rounded bg-zinc-800 p-1.5 text-white hover:bg-zinc-700"
                        title={isPlaying ? "Pausar" : "Play"}
                      >
                        {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                      </button>
                    )}
                    {[
                      { label: "-5s", delta: -5 },
                      { label: "-1s", delta: -1 },
                      { label: "-1f", delta: -1 / 30 },
                      { label: "+1f", delta: 1 / 30 },
                      { label: "+1s", delta: 1 },
                      { label: "+5s", delta: 5 },
                    ].map((b) => (
                      <button
                        key={b.label}
                        type="button"
                        onClick={() => stepFrame(b.delta)}
                        className="inline-flex items-center rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-mono text-zinc-200 hover:border-indigo-500"
                      >
                        {b.delta < 0 && <ChevronLeft className="w-2.5 h-2.5" />}
                        {b.label}
                        {b.delta > 0 && <ChevronRight className="w-2.5 h-2.5" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={handleCaptureCurrentFrame}
                    disabled={capturing}
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {capturing ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3 h-3" />
                    )}
                    Usar este frame
                  </button>
                  <button
                    type="button"
                    onClick={handleImportManualBackground}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-[11px] text-zinc-200 hover:bg-zinc-700"
                    title="Importar print manual"
                  >
                    <ImagePlus className="w-3 h-3" />
                    Print
                  </button>
                </div>
              </div>
            )}

            {/* Expressão Facial */}
            <div className="space-y-1.5 border-t border-zinc-800 pt-2">
              <label className="text-[11px] text-zinc-400">Expressão Facial</label>
              <input
                type="text"
                value={expression}
                onChange={(e) => setExpression(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
              />
              <div className="flex flex-wrap gap-1">
                {EXPRESSION_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setExpression(preset)}
                    className="rounded border border-zinc-700 bg-zinc-800/80 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:border-indigo-500"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Estilo Extra */}
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">Estilo extra (opcional)</label>
              <input
                type="text"
                value={extraStyle}
                onChange={(e) => setExtraStyle(e.target.value)}
                placeholder="Ex: clima sombrio, contraste dramático"
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            {/* Link para as 5 fotos do rosto */}
            <button
              type="button"
              onClick={onGoToSettings}
              className="w-full inline-flex items-center justify-between rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-indigo-500"
            >
              <span className="inline-flex items-center gap-1.5">
                <UserCircle2 className="w-3.5 h-3.5 text-indigo-400" />
                {faceRefs.length}/5 fotos do rosto cadastradas
              </span>
              <Settings className="w-3 h-3 text-zinc-500" />
            </button>
          </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Frame selecionado compacto (quando ainda não há thumb gerada) */}
      {!activeGenerated && selectedFrame && (
        <div className="space-y-1">
          <div className="text-[11px] text-emerald-400">{selectedFrame.label}</div>
          <img
            src={api.toAssetUrl(selectedFrame.path)}
            alt="Frame selecionado"
            className="aspect-video w-full rounded-lg border border-emerald-700/60 object-cover bg-black"
          />
        </div>
      )}

      {/* Resultado 16:9 */}
      {activeGenerated ? (
        <div className="space-y-2.5">
          <img
            src={api.toAssetUrl(activeGenerated.path)}
            alt="Thumbnail gerada"
            className="aspect-video w-full rounded-lg border border-zinc-700 object-cover"
          />

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[10px] text-zinc-400">
              {activeGenerated.width}×{activeGenerated.height} ·{" "}
              {(activeGenerated.size_bytes / 1024).toFixed(0)} KB
            </span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => api.openPath(activeGenerated.path)}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
              >
                <ExternalLink className="w-3 h-3" />
                Abrir
              </button>
              <button
                type="button"
                onClick={handleSaveThumbnail}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
              >
                <Download className="w-3 h-3" />
                Salvar
              </button>
            </div>
          </div>

          {savedMsg && <p className="text-[11px] text-emerald-400 truncate">{savedMsg}</p>}

          {thumbnails.length > 1 && (
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {thumbnails.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => setActiveGenerated(item)}
                  className={`h-11 w-20 shrink-0 overflow-hidden rounded border ${
                    activeGenerated.path === item.path
                      ? "border-indigo-500 ring-2 ring-indigo-500/40"
                      : "border-zinc-700"
                  }`}
                >
                  <img
                    src={api.toAssetUrl(item.path)}
                    alt="Variação"
                    className="h-full w-full object-cover"
                  />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        !selectedFrame && (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-4 text-center text-xs text-zinc-500">
            Expanda <strong>Opções</strong> para escolher o frame do vídeo ou clique em <strong>Gerar Thumbnail</strong>.
          </div>
        )
      )}
    </section>
  );
}
