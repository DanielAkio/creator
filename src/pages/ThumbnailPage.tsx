import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Trash2,
  UserCircle2,
} from "lucide-react";
import {
  api,
  defaultThumbnailPath,
  formatPreciseTimestamp,
  formatTimestamp,
  formatTimestampInput,
  parseTimestampInput,
  scannedFramesToExtracted,
} from "../lib/tauri";
import type {
  AppSettings,
  ExtractedFrame,
  MediaInfo,
  SeriesProfile,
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
  thumbnails: ThumbnailResult[];
  onThumbnailsChange: (thumbs: ThumbnailResult[]) => void;
  embedded?: boolean;
}

interface ReactionGroup {
  id: string;
  label: string;
  items: string[];
}

const REACTION_GROUPS: ReactionGroup[] = [
  {
    id: "choque",
    label: "Choque",
    items: [
      "chocado e boquiaberto",
      "olhos arregalados de espanto",
      "incrédulo e desacreditado",
      "surpreso e maravilhado",
      "queixo caído sem acreditar",
    ],
  },
  {
    id: "medo",
    label: "Medo",
    items: [
      "assustado e em pânico",
      "aterrorizado olhando para o perigo",
      "tenso e apreensivo",
      "desesperado e suando frio",
      "em alerta e desconfiado",
    ],
  },
  {
    id: "acao",
    label: "Ação",
    items: [
      "focado e determinado",
      "sério e concentrado",
      "indignado e furioso",
      "frustrado e incrédulo",
      "preparado para a batalha",
    ],
  },
  {
    id: "humor",
    label: "Humor",
    items: [
      "rindo muito e se divertindo",
      "sorriso empolgado e animado",
      "comemorando vitória eufórico",
      "aliviado após escapar por pouco",
      "sorriso confiante e provocador",
    ],
  },
  {
    id: "misterio",
    label: "Mistério",
    items: [
      "curioso e intrigado",
      "confuso tentando entender",
      "admirado com a paisagem",
      "triste e abalado",
      "pensativo e cauteloso",
    ],
  },
];

const FINE_TUNE_STEPS = [
  { label: "-1s", delta: -1 },
  { label: "-0.2s", delta: -0.2 },
  { label: "+0.2s", delta: 0.2 },
  { label: "+1s", delta: 1 },
];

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
  const frameReqIdRef = useRef(0);

  const [selectedFramePath, setSelectedFramePath] = useState<string | null>(
    frames[0]?.path ?? null
  );
  const selectedFrame =
    frames.find((f) => f.path === selectedFramePath) ?? frames[0] ?? null;

  const [selectedMomentIdx, setSelectedMomentIdx] = useState<number | null>(null);
  const [timestampInput, setTimestampInput] = useState("");
  const [extractingFrame, setExtractingFrame] = useState(false);
  const [refreshingDir, setRefreshingDir] = useState(false);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [reactionCategory, setReactionCategory] = useState<string>("all");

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
    if (frames.length === 0) {
      setSelectedFramePath(null);
    } else if (!frames.some((f) => f.path === selectedFramePath)) {
      setSelectedFramePath(frames[0].path);
    }
  }, [frames, selectedFramePath]);

  useEffect(() => {
    frameReqIdRef.current += 1;
    setSelectedMomentIdx(null);
    setExtractingFrame(false);
    setRefreshingDir(false);
    setFrameError(null);
    setSavedMsg(null);
    setError(null);
    setSelectedFramePath(frames[0]?.path ?? null);
    setTimestampInput(
      frames[0]?.timestampSec !== undefined
        ? formatTimestampInput(frames[0].timestampSec)
        : ""
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaInfo?.path]);

  useEffect(() => {
    if (selectedFrame?.timestampSec !== undefined) {
      setTimestampInput(formatTimestampInput(selectedFrame.timestampSec));
    }
  }, [selectedFrame?.path, selectedFrame?.timestampSec]);

  useEffect(() => {
    if (seoResult?.highlight_moments?.[0]?.recommended_expression) {
      setExpression(seoResult.highlight_moments[0].recommended_expression);
    }
  }, [seoResult]);

  const clampTimestamp = (sec: number): number => {
    const dur = mediaInfo?.duration ?? 0;
    const maxSec = dur > 0.1 ? dur - 0.1 : Math.max(0, dur);
    const raw = dur > 0 ? Math.min(maxSec, Math.max(0, sec)) : Math.max(0, sec);
    return Math.round(raw * 100) / 100;
  };

  const upsertFrame = (item: ExtractedFrame) => {
    const rest = frames.filter((f) => f.path !== item.path);
    onFramesChange([item, ...rest]);
    setSelectedFramePath(item.path);
  };

  const loadFrameAtTimestamp = async (sec: number) => {
    if (!mediaInfo) return;
    const target = clampTimestamp(sec);
    const reqId = ++frameReqIdRef.current;
    setExtractingFrame(true);
    setFrameError(null);
    setTimestampInput(formatTimestampInput(target));
    try {
      const savedPath = await api.extractVideoFrame(mediaInfo.path, target);
      if (frameReqIdRef.current !== reqId) return;
      const item: ExtractedFrame = {
        id: `frame-${Date.now()}`,
        path: savedPath,
        label: `Frame (${formatPreciseTimestamp(target)})`,
        timestampSec: target,
      };
      upsertFrame(item);
    } catch (err) {
      if (frameReqIdRef.current !== reqId) return;
      setFrameError(`Erro ao extrair frame: ${String(err)}`);
    } finally {
      if (frameReqIdRef.current === reqId) {
        setExtractingFrame(false);
      }
    }
  };

  const handleSelectMoment = (
    moment: {
      timestamp_seconds: number;
      recommended_expression: string;
    },
    idx: number
  ) => {
    setSelectedMomentIdx(idx);
    if (moment.recommended_expression) {
      setExpression(moment.recommended_expression);
    }
    const formatted = formatTimestampInput(moment.timestamp_seconds);
    setTimestampInput(formatted);
    void loadFrameAtTimestamp(moment.timestamp_seconds);
  };

  const handleLoadTypedTimestamp = (e: FormEvent) => {
    e.preventDefault();
    if (!mediaInfo) return;
    const parsed = parseTimestampInput(timestampInput);
    if (parsed === null) {
      setFrameError("Formato inválido. Use MM:SS ou HH:MM:SS (ex: 14:25 ou 00:14:25.5).");
      return;
    }
    if (mediaInfo.duration > 0 && parsed > mediaInfo.duration) {
      setFrameError(
        `O horário passa da duração do vídeo (${formatTimestamp(mediaInfo.duration)}).`
      );
      return;
    }
    setSelectedMomentIdx(null);
    void loadFrameAtTimestamp(parsed);
  };

  const handleFineTune = (deltaSec: number) => {
    if (selectedFrame?.timestampSec === undefined) return;
    setSelectedMomentIdx(null);
    void loadFrameAtTimestamp(selectedFrame.timestampSec + deltaSec);
  };

  const handleImportManualBackground = async () => {
    if (!mediaInfo) return;
    const picked = await api.pickImageFiles(true);
    if (picked.length === 0) return;
    frameReqIdRef.current += 1;
    setExtractingFrame(false);
    setFrameError(null);
    setSelectedMomentIdx(null);

    try {
      const importedItems: ExtractedFrame[] = [];
      for (const source of picked) {
        const destPath = await api.importThumbnailReference(mediaInfo.path, source);
        const name = destPath.split(/[\\/]/).pop() ?? "Print";
        importedItems.push({
          id: `import-${destPath}`,
          path: destPath,
          label: name,
        });
      }
      const importedPaths = new Set(importedItems.map((i) => i.path));
      const next = [...importedItems, ...frames.filter((f) => !importedPaths.has(f.path))];
      onFramesChange(next);
      setSelectedFramePath(importedItems[0].path);
    } catch (err) {
      setFrameError(`Erro ao importar print(s): ${String(err)}`);
    }
  };

  const handleRefreshThumbnailDir = async () => {
    if (!mediaInfo || refreshingDir) return;
    setRefreshingDir(true);
    setFrameError(null);
    try {
      const scan = await api.scanEpisodeFiles(mediaInfo.path);
      const nextFrames = scannedFramesToExtracted(scan.reference_frames);
      onFramesChange(nextFrames);
      if (scan.thumbnails.length > 0) {
        onThumbnailsChange(
          scan.thumbnails.map((t) => ({
            path: t.path,
            width: t.width,
            height: t.height,
            size_bytes: t.size_bytes,
            model: "",
          }))
        );
      } else {
        onThumbnailsChange([]);
      }
      if (nextFrames.length === 0) {
        setSelectedFramePath(null);
      } else if (!nextFrames.some((f) => f.path === selectedFramePath)) {
        setSelectedFramePath(nextFrames[0].path);
      }
    } catch (err) {
      setFrameError(`Erro ao recarregar pasta: ${String(err)}`);
    } finally {
      setRefreshingDir(false);
    }
  };

  const handleDeleteFrame = async (target: ExtractedFrame) => {
    if (!mediaInfo) return;
    setFrameError(null);
    try {
      await api.deleteThumbnailFile(mediaInfo.path, target.path);
      const next = frames.filter((f) => f.path !== target.path);
      onFramesChange(next);
      if (selectedFramePath === target.path) {
        setSelectedFramePath(next[0]?.path ?? null);
      }
    } catch (err) {
      setFrameError(`Erro ao remover arquivo: ${String(err)}`);
    }
  };

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    setSavedMsg(null);
    try {
      const maxExistingIndex = thumbnails.reduce((max, t) => {
        const m = t.path.match(/(?:^|[\\/])thumbnail_(\d+)\.(?:jpg|jpeg|png)$/i);
        const n = m ? Number(m[1]) : 0;
        return Number.isFinite(n) && n > max ? n : max;
      }, 0);
      const nextIndex = maxExistingIndex + 1;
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
        setSavedMsg(`Salva automaticamente em thumbnail/${res.path.split(/[\\/]/).pop()}`);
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

  const seoReady = seoResult !== null;
  const isDone = !generating && thumbnails.length > 0;
  const progressPct = generating ? 65 : isDone ? 100 : 0;
  const suggestedReaction =
    (selectedMomentIdx !== null
      ? seoResult?.highlight_moments?.[selectedMomentIdx]?.recommended_expression
      : seoResult?.highlight_moments?.[0]?.recommended_expression) || "";
  const visibleReactions =
    reactionCategory === "all"
      ? REACTION_GROUPS.flatMap((g) => g.items)
      : REACTION_GROUPS.find((g) => g.id === reactionCategory)?.items ?? [];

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
          : "Escolha 1 momento abaixo ou informe o horário exato do vídeo.";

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
              title="Opções de estilo e fotos do rosto"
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

      {/* 1. Momentos Sugeridos pelo SEO */}
      {seoReady && seoResult?.highlight_moments && seoResult.highlight_moments.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-zinc-400">
            1. Momentos sugeridos pelo SEO (clique para pré-visualizar o frame):
          </div>
          <div className="space-y-1.5">
            {seoResult.highlight_moments.map((m, idx) => {
              const active = selectedMomentIdx === idx;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleSelectMoment(m, idx)}
                  className={`w-full rounded-lg border p-2.5 text-left transition ${
                    active
                      ? "border-indigo-500 bg-indigo-950/40 ring-1 ring-indigo-500/40"
                      : "border-zinc-800 bg-zinc-950 hover:border-indigo-500/70"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] font-semibold text-amber-400">
                      {m.timestamp_label}
                    </span>
                    {m.recommended_expression && (
                      <span className="text-[11px] text-indigo-300">
                        {m.recommended_expression}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] leading-relaxed text-zinc-300">
                    {m.reason}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 2. Frame de Referência: diretório .creator/thumbnail + múltiplos frames/prints */}
      {seoReady && (
        <div className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              2. Frame de referência
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {mediaInfo && (
                <button
                  type="button"
                  onClick={() => void api.openPath(mediaInfo.path)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700"
                  title="Abrir o vídeo no player padrão do sistema para achar o horário exato"
                >
                  <ExternalLink className="w-3 h-3 text-indigo-400" />
                  Player
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleImportManualBackground()}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                title="Importar um ou mais prints para .creator/thumbnail/"
              >
                <ImagePlus className="w-3 h-3" />
                Importar print
              </button>
              {mediaInfo && (
                <>
                  <button
                    type="button"
                    onClick={() => void api.openThumbnailDir(mediaInfo.path)}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                    title="Abrir pasta .creator/thumbnail/"
                  >
                    <FolderOpen className="w-3 h-3" />
                    Pasta
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRefreshThumbnailDir()}
                    disabled={refreshingDir}
                    className="inline-flex items-center rounded-md border border-zinc-700 bg-zinc-800 p-1 text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                    title="Recarregar arquivos da pasta .creator/thumbnail/"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingDir ? "animate-spin" : ""}`} />
                  </button>
                </>
              )}
            </div>
          </div>

          {mediaInfo && (
            <form onSubmit={handleLoadTypedTimestamp} className="space-y-1.5">
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={timestampInput}
                  onChange={(e) => {
                    setTimestampInput(e.target.value);
                    if (frameError) setFrameError(null);
                  }}
                  placeholder="Ex: 14:25 ou 00:14:25.5"
                  aria-label="Horário do frame no vídeo"
                  className="flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={extractingFrame || !timestampInput.trim()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 shrink-0"
                >
                  {extractingFrame ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  Carregar frame
                </button>
              </div>
              {mediaInfo.duration > 0 && (
                <div className="flex items-center justify-between text-[10px] text-zinc-500">
                  <span>Aceita MM:SS, HH:MM:SS ou com décimos (.5).</span>
                  <span className="font-mono">
                    00:00:00 – {formatTimestamp(mediaInfo.duration)}
                  </span>
                </div>
              )}
            </form>
          )}

          {frameError && (
            <div className="rounded-md border border-rose-800/80 bg-rose-950/40 px-2.5 py-1.5 text-[11px] text-rose-300">
              {frameError}
            </div>
          )}

          {selectedFrame ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-emerald-400 truncate">
                  {selectedFrame.label}
                </span>
                {selectedFrame.timestampSec !== undefined && (
                  <div className="flex items-center gap-1">
                    {FINE_TUNE_STEPS.map((b) => (
                      <button
                        key={b.label}
                        type="button"
                        disabled={extractingFrame}
                        onClick={() => handleFineTune(b.delta)}
                        className="inline-flex items-center rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-200 hover:border-indigo-500 disabled:opacity-50"
                      >
                        {b.delta < 0 && <ChevronLeft className="w-2.5 h-2.5" />}
                        {b.label}
                        {b.delta > 0 && <ChevronRight className="w-2.5 h-2.5" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="relative overflow-hidden rounded-lg border border-emerald-700/60 bg-black">
                <img
                  src={api.toAssetUrl(selectedFrame.path)}
                  alt="Frame selecionado como referência"
                  className={`aspect-video w-full object-cover transition-opacity ${
                    extractingFrame ? "opacity-50" : "opacity-100"
                  }`}
                />
                {extractingFrame && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-950/85 px-3 py-1 text-[11px] text-zinc-200">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                      Extraindo frame...
                    </span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-4 text-center text-xs text-zinc-500">
              {extractingFrame ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
                  <span>Extraindo frame...</span>
                </>
              ) : (
                <span>
                  Clique em um momento sugerido, informe o horário do vídeo ou importe prints para <code>.creator/thumbnail/</code>.
                </span>
              )}
            </div>
          )}

          {/* Galeria de frames e prints salvos em .creator/thumbnail/ */}
          {frames.length > 0 && (
            <div className="space-y-1.5 border-t border-zinc-800 pt-2">
              <div className="text-[10px] text-zinc-400">
                Arquivos em <span className="font-mono">.creator/thumbnail/</span> ({frames.length})
              </div>
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {frames.map((item) => {
                  const isActive = selectedFrame?.path === item.path;
                  return (
                    <div
                      key={item.path}
                      className={`group relative h-14 w-24 shrink-0 overflow-hidden rounded border transition ${
                        isActive
                          ? "border-emerald-500 ring-2 ring-emerald-500/40"
                          : "border-zinc-700 hover:border-indigo-500"
                      }`}
                      title={item.label}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMomentIdx(null);
                          setSelectedFramePath(item.path);
                        }}
                        className="h-full w-full block"
                      >
                        <img
                          src={api.toAssetUrl(item.path)}
                          alt={item.label}
                          className="h-full w-full object-cover"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteFrame(item);
                        }}
                        className="absolute right-0.5 top-0.5 rounded bg-black/80 p-0.5 text-zinc-300 opacity-0 transition group-hover:opacity-100 hover:text-rose-400"
                        title="Excluir arquivo de .creator/thumbnail/"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/70 px-1 py-0.5 text-[9px] font-mono text-zinc-200 truncate">
                        {item.timestampSec !== undefined
                          ? formatTimestampInput(item.timestampSec)
                          : item.label}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. Reação do Rosto */}
      {seoReady && (
        <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
              <Smile className="w-3.5 h-3.5 text-amber-400" />
              3. Reação do rosto
            </span>
            {suggestedReaction && (
              <button
                type="button"
                onClick={() => setExpression(suggestedReaction)}
                className={`rounded-full border px-2 py-0.5 text-[10px] transition ${
                  expression === suggestedReaction
                    ? "border-amber-500 bg-amber-500/20 text-amber-300"
                    : "border-zinc-700 bg-zinc-900 text-zinc-400 hover:border-amber-500/70 hover:text-amber-300"
                }`}
                title="Usar reação sugerida pelo SEO"
              >
                SEO: {suggestedReaction}
              </button>
            )}
          </div>

          <input
            type="text"
            value={expression}
            onChange={(e) => setExpression(e.target.value)}
            placeholder="Descreva a reação desejada para o rosto..."
            className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
          />

          {/* Abas de Categoria */}
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => setReactionCategory("all")}
              className={`rounded px-2 py-0.5 text-[10px] font-medium transition ${
                reactionCategory === "all"
                  ? "bg-indigo-600 text-white"
                  : "bg-zinc-800/80 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Todas
            </button>
            {REACTION_GROUPS.map((group) => (
              <button
                key={group.id}
                type="button"
                onClick={() => setReactionCategory(group.id)}
                className={`rounded px-2 py-0.5 text-[10px] font-medium transition ${
                  reactionCategory === group.id
                    ? "bg-indigo-600 text-white"
                    : "bg-zinc-800/80 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {group.label}
              </button>
            ))}
          </div>

          {/* Chips de Reação */}
          <div
            className={`flex flex-wrap gap-1 ${
              reactionCategory === "all" ? "max-h-32 overflow-y-auto pr-1" : ""
            }`}
          >
            {visibleReactions.map((preset) => {
              const active = expression.trim().toLowerCase() === preset.toLowerCase();
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setExpression(preset)}
                  className={`rounded-md border px-2 py-1 text-[10px] transition ${
                    active
                      ? "border-indigo-500 bg-indigo-500/20 text-indigo-200 font-medium"
                      : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-indigo-500/70"
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Opções Retráteis: Estilo extra e Fotos do Rosto */}
      {seoReady && showOptions && (
        <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-xs">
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

      {/* Resultado 16:9 */}
      {activeGenerated && (
        <div className="space-y-2.5 border-t border-zinc-800 pt-3">
          <div className="text-[11px] font-medium text-zinc-300">Thumbnail gerada</div>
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
      )}
    </section>
  );
}
