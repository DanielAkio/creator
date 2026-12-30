import { useState, type ReactNode } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Hash,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  Tag,
} from "lucide-react";
import { api, formatTranscriptText } from "../lib/tauri";
import type {
  AppSettings,
  SeriesProfile,
  TranscriptSegment,
  YoutubeSeoResult,
} from "../types";

interface Props {
  settings: AppSettings;
  series: SeriesProfile[];
  selectedSeriesId: string;
  episodeNumber: number | null;
  onEpisodeNumberChange: (ep: number | null) => void;
  segments: TranscriptSegment[];
  transcribeBusy?: boolean;
  seoResult: YoutubeSeoResult | null;
  onSeoResult: (res: YoutubeSeoResult) => void;
  thumbnailSection?: ReactNode;
}

export function YoutubeSeoPage({
  settings,
  series,
  selectedSeriesId,
  episodeNumber,
  onEpisodeNumberChange,
  segments,
  transcribeBusy = false,
  seoResult,
  onSeoResult,
  thumbnailSection,
}: Props) {
  const [extraInstructions, setExtraInstructions] = useState("");
  const [showOptions, setShowOptions] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const activeSeries = series.find((s) => s.id === selectedSeriesId) ?? null;
  const effectiveTranscript = formatTranscriptText(segments, true);

  const handleCopy = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const needsEpisodeNumber =
    Boolean(activeSeries) && (!episodeNumber || episodeNumber < 1);
  const canGenerateSeo =
    !transcribeBusy && !needsEpisodeNumber && effectiveTranscript.trim().length > 0;

  const handleGenerate = async () => {
    if (transcribeBusy || effectiveTranscript.trim().length === 0) {
      setError("Aguarde a transcrição finalizar completamente antes de gerar o SEO.");
      return;
    }
    if (needsEpisodeNumber) {
      setError("Preencha o número do episódio (Ep #) antes de gerar o SEO.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.generateYoutubeSeo({
        model: settings.gemini_text_model || "gemini-4-hydrogen",
        transcript_text: effectiveTranscript,
        game_name: activeSeries?.game_name || "Vídeo avulso",
        episode_number: activeSeries ? (episodeNumber as number) : 0,
        title_pattern: activeSeries
          ? activeSeries.title_pattern || "{jogo} #{episodio} - {titulo}"
          : "{titulo}",
        game_summary: activeSeries?.game_summary || "",
        series_hashtags: activeSeries?.hashtags || "",
        extra_instructions:
          [activeSeries?.context_prompt, extraInstructions].filter(Boolean).join(" | ") ||
          null,
      });
      onSeoResult(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const isDone = !loading && seoResult !== null;
  const progressPct = loading ? 65 : isDone ? 100 : 0;
  const statusText = loading
    ? "Gerando títulos, descrição e momentos no Gemini..."
    : transcribeBusy
      ? "Bloqueado: aguardando finalizar a transcrição..."
      : needsEpisodeNumber
        ? "Preencha o número do episódio (Ep #) antes de gerar o SEO."
        : isDone
          ? `${seoResult.titles.length} títulos · descrição · ${seoResult.highlight_moments?.length ?? 0} momentos prontos.`
          : segments.length > 0
            ? `Transcrição finalizada (${segments.length} trechos). Clique em Gerar.`
            : "Aguardando transcrição do episódio...";

  return (
    <section className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3.5">
      {/* Cabeçalho Minimalista: Título + Opções + Ação */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
          <h3 className="text-sm font-bold text-white truncate">3. SEO</h3>
          {isDone && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeSeries && (
            <div
              className={`flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs ${
                needsEpisodeNumber
                  ? "border-amber-500/70 bg-amber-950/20"
                  : "border-zinc-700 bg-zinc-950"
              }`}
            >
              <span
                className={needsEpisodeNumber ? "text-amber-300" : "text-zinc-400"}
              >
                Ep #
              </span>
              <input
                type="number"
                min={1}
                value={episodeNumber ?? ""}
                placeholder="--"
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    onEpisodeNumberChange(null);
                    return;
                  }
                  const n = parseInt(raw, 10);
                  onEpisodeNumberChange(Number.isFinite(n) && n >= 1 ? n : null);
                }}
                className="w-11 bg-transparent font-semibold text-white placeholder:text-zinc-500 focus:outline-none"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowOptions((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800/80 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
            title="Instrução extra para o Gemini"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {showOptions ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>

          <button
            type="button"
            onClick={handleGenerate}
            disabled={loading || !canGenerateSeo}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            {loading
              ? "Gerando..."
              : transcribeBusy
                ? "Aguardando transcrição..."
                : needsEpisodeNumber
                  ? "Informe o Ep #"
                  : isDone
                    ? "Regenerar"
                    : "Gerar SEO"}
          </button>
        </div>
      </div>

      {/* Barra de Progresso */}
      <div className="space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className={`h-full transition-all duration-300 ${
              loading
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

      {showOptions && (
        <div className="space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
          <label className="text-[11px] text-zinc-400">
            Instrução extra para este episódio (opcional)
          </label>
          <input
            type="text"
            value={extraInstructions}
            onChange={(e) => setExtraInstructions(e.target.value)}
            placeholder='Ex: "focar na luta contra o boss"'
            className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Conteúdo em largura total: Textos SEO (esquerda) + Thumbnail (direita) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-7 space-y-4">
          {seoResult ? (
            <>
              {/* Títulos */}
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-zinc-300">
                  Títulos Sugeridos ({seoResult.titles.length})
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                  {seoResult.titles.map((title, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2"
                    >
                      <span className="text-xs text-zinc-100 leading-snug">{title}</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(`title-${idx}`, title)}
                        className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700 shrink-0"
                      >
                        {copiedKey === `title-${idx}` ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        {copiedKey === `title-${idx}` ? "Copiado" : "Copiar"}
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Descrição + Hashtags */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                    <Hash className="w-3.5 h-3.5 text-indigo-400" />
                    Descrição
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy("desc", seoResult.description)}
                    className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                  >
                    {copiedKey === "desc" ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedKey === "desc" ? "Copiado" : "Copiar descrição"}
                  </button>
                </div>
                <pre className="whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-sans text-xs leading-relaxed text-zinc-200">
                  {seoResult.description}
                </pre>
              </div>

              {/* Tags da Série (cópia rápida) */}
              {activeSeries?.youtube_tags?.trim() && (() => {
                const seriesTagsText = activeSeries.youtube_tags.trim();
                const seriesTagsList = seriesTagsText
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean);
                return (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                        <Tag className="w-3.5 h-3.5 text-emerald-400" />
                        Tags da Série ({seriesTagsText.length}/500)
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy("series-tags", seriesTagsText)}
                        className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                      >
                        {copiedKey === "series-tags" ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        {copiedKey === "series-tags" ? "Copiado" : "Copiar tags"}
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {seriesTagsList.map((tag, i) => (
                        <span
                          key={i}
                          className="rounded-full border border-zinc-700 bg-zinc-950 px-2.5 py-0.5 text-[11px] text-zinc-300"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </>
          ) : (
            <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-6 text-center text-xs text-zinc-500">
              Gere títulos, descrição e momentos marcantes assim que a transcrição terminar.
            </div>
          )}
        </div>

        {/* Thumbnail ao lado direito dentro do SEO */}
        {thumbnailSection && <div className="xl:col-span-5">{thumbnailSection}</div>}
      </div>
    </section>
  );
}
