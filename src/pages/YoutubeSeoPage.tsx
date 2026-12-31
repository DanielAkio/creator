import { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  FileCode2,
  Hash,
  Image as ImageIcon,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  Tag,
} from "lucide-react";
import { Modal } from "../components/Modal";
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
  segments: TranscriptSegment[];
  transcribeBusy?: boolean;
  seoResult: YoutubeSeoResult | null;
  onSeoResult: (res: YoutubeSeoResult) => void;
  onOpenContextModal: () => void;
  onOpenPromptsSettings: () => void;
  onGoToThumbnail: (momentIndex?: number) => void;
}

export function YoutubeSeoPage({
  settings,
  series,
  selectedSeriesId,
  episodeNumber,
  segments,
  transcribeBusy = false,
  seoResult,
  onSeoResult,
  onOpenContextModal,
  onOpenPromptsSettings,
  onGoToThumbnail,
}: Props) {
  const [extraInstructions, setExtraInstructions] = useState("");
  const [optionsOpen, setOptionsOpen] = useState(false);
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
      setError("Defina o número do episódio (Ep #) antes de gerar o SEO.");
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
      onSeoResult({
        ...res,
        selected_title: res.titles[0] ?? "",
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const selectedTitle = seoResult?.selected_title ?? "";
  const handleSelectTitle = (title: string) => {
    if (!seoResult) return;
    onSeoResult({ ...seoResult, selected_title: title });
  };

  const isDone = !loading && seoResult !== null;
  const progressPct = loading ? 65 : isDone ? 100 : 0;
  const statusText = loading
    ? "Gerando títulos, descrição e momentos no Gemini..."
    : transcribeBusy
      ? "Aguardando finalizar a transcrição em segundo plano..."
      : needsEpisodeNumber
        ? "Defina o número do episódio (Ep #) antes de gerar o SEO."
        : isDone
          ? `${seoResult.titles.length} títulos · descrição · ${seoResult.highlight_moments?.length ?? 0} momentos prontos.`
          : segments.length > 0
            ? `Transcrição finalizada (${segments.length} trechos). Pronto para gerar.`
            : "Aguardando transcrição do episódio...";

  return (
    <section className="flex flex-col space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/70 p-5">
      {/* Cabeçalho Limpo */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-amber-400" />
          <h2 className="truncate text-base font-bold text-white">SEO do YouTube</h2>
          {isDone && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setOptionsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
            title="Instruções extras e prompts do Gemini"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Ajustes</span>
          </button>

          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={loading || !canGenerateSeo}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {loading
              ? "Gerando..."
              : transcribeBusy
                ? "Aguardando transcrição..."
                : isDone
                  ? "Regenerar"
                  : "Gerar SEO"}
          </button>

          {isDone && (
            <button
              type="button"
              onClick={() => onGoToThumbnail()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <span>Ir para Thumbnail</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Barra de Progresso */}
      <div className="space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className={`h-full transition-all duration-300 ${
              loading
                ? "animate-pulse bg-indigo-500"
                : isDone
                  ? "bg-emerald-500"
                  : "bg-indigo-500"
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <p className="truncate text-[11px] text-zinc-400" title={statusText}>
          {statusText}
        </p>
      </div>

      {needsEpisodeNumber && (
        <button
          type="button"
          onClick={onOpenContextModal}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-amber-500/60 bg-amber-950/25 px-4 py-2.5 text-left text-xs text-amber-200 hover:bg-amber-950/40"
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              A série <strong>{activeSeries?.game_name}</strong> precisa de um número de episódio
              (Ep #). Clique aqui para definir.
            </span>
          </span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" />
        </button>
      )}

      {error && (
        <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3.5 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Conteúdo em 2 colunas espaçosas */}
      {seoResult ? (
        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
          {/* Esquerda: Títulos + Descrição */}
          <div className="space-y-5 xl:col-span-7">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-zinc-300">
                  Títulos Sugeridos ({seoResult.titles.length})
                </div>
                <span className="text-[11px] text-zinc-500">
                  Clique em um título para usar no YouTube
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {seoResult.titles.map((title, idx) => {
                  const isSelected = selectedTitle.trim() === title.trim();
                  return (
                    <div
                      key={idx}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition ${
                        isSelected
                          ? "border-emerald-500 bg-emerald-950/25 ring-1 ring-emerald-500/30"
                          : "border-zinc-800 bg-zinc-950 hover:border-zinc-600"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectTitle(title)}
                        aria-pressed={isSelected}
                        className="group flex flex-1 items-start gap-2.5 text-left"
                      >
                        {isSelected ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                        ) : (
                          <Circle className="mt-0.5 h-4 w-4 shrink-0 text-zinc-600 group-hover:text-zinc-400" />
                        )}
                        <span className="space-y-1">
                          <span className="block text-xs leading-snug text-zinc-100">
                            {title}
                          </span>
                          {isSelected && (
                            <span className="inline-block rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                              Selecionado
                            </span>
                          )}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopy(`title-${idx}`, title)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                      >
                        {copiedKey === `title-${idx}` ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedKey === `title-${idx}` ? "Copiado" : "Copiar"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                  <Hash className="h-3.5 w-3.5 text-indigo-400" />
                  Descrição
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy("desc", seoResult.description)}
                  className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                >
                  {copiedKey === "desc" ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedKey === "desc" ? "Copiado" : "Copiar descrição"}
                </button>
              </div>
              <pre className="whitespace-pre-wrap rounded-xl border border-zinc-800 bg-zinc-950 p-4 font-sans text-xs leading-relaxed text-zinc-200">
                {seoResult.description}
              </pre>
            </div>
          </div>

          {/* Direita: Tags da Série + Momentos Marcantes */}
          <div className="space-y-5 xl:col-span-5">
            {activeSeries?.youtube_tags?.trim() && (() => {
              const seriesTagsText = activeSeries.youtube_tags.trim();
              const seriesTagsList = seriesTagsText
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean);
              return (
                <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                      <Tag className="h-3.5 w-3.5 text-emerald-400" />
                      Tags da Série ({seriesTagsText.length}/500)
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy("series-tags", seriesTagsText)}
                      className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                    >
                      {copiedKey === "series-tags" ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedKey === "series-tags" ? "Copiado" : "Copiar tags"}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {seriesTagsList.map((tag, i) => (
                      <span
                        key={i}
                        className="rounded-full border border-zinc-700 bg-zinc-900 px-2.5 py-0.5 text-[11px] text-zinc-300"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })()}

            {seoResult.highlight_moments && seoResult.highlight_moments.length > 0 && (
              <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                  <ImageIcon className="h-3.5 w-3.5 text-fuchsia-400" />
                  Momentos Marcantes Sugeridos ({seoResult.highlight_moments.length})
                </div>

                <div className="space-y-2">
                  {seoResult.highlight_moments.map((m, idx) => (
                    <div
                      key={idx}
                      className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/80 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-amber-400">
                            {m.timestamp_label}
                          </span>
                          {m.recommended_expression && (
                            <span className="rounded-full border border-indigo-500/40 bg-indigo-950/40 px-2 py-0.5 text-[10px] text-indigo-300">
                              {m.recommended_expression}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onGoToThumbnail(idx)}
                          className="inline-flex items-center gap-1 rounded-lg border border-fuchsia-500/40 bg-fuchsia-600/15 px-2.5 py-1 text-[11px] font-medium text-fuchsia-300 hover:bg-fuchsia-600/25"
                        >
                          <span>Usar na Thumbnail</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                      <p className="text-xs leading-relaxed text-zinc-300">{m.reason}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 p-8 text-center space-y-2">
          <Sparkles className="h-7 w-7 text-zinc-600" />
          <p className="text-sm font-medium text-zinc-300">
            {transcribeBusy
              ? "Aguardando a transcrição terminar..."
              : segments.length > 0
                ? "Tudo pronto para gerar o SEO deste episódio."
                : "Finalize a transcrição na Etapa 1 para liberar o SEO."}
          </p>
          <p className="text-xs text-zinc-500">
            O Gemini gera 10 opções de título, descrição em primeira pessoa e 3 momentos marcantes
            para a Thumbnail.
          </p>
        </div>
      )}

      {/* Modal de Configurações de SEO */}
      <Modal
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        title="Configurações de SEO"
        subtitle="Instrução extra para este episódio e acesso rápido aos prompts globais"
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
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">
              Instrução extra para este episódio (opcional)
            </label>
            <textarea
              rows={3}
              value={extraInstructions}
              onChange={(e) => setExtraInstructions(e.target.value)}
              placeholder='Ex: "focar na luta contra o boss final e no susto na caverna"'
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
            <div className="space-y-0.5">
              <div className="text-xs font-medium text-zinc-200">Modelo ativo do Gemini</div>
              <div className="font-mono text-[11px] text-indigo-300">
                {settings.gemini_text_model || "gemini-4-hydrogen"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setOptionsOpen(false);
                onOpenPromptsSettings();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
            >
              <FileCode2 className="h-3.5 w-3.5 text-amber-400" />
              Editar prompts do Gemini
            </button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
