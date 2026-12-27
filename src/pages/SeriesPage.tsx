import { useState } from "react";
import { Gamepad2, ImagePlus, Loader2, Pencil, Plus, Save, Sparkles, Trash2, X } from "lucide-react";
import { api } from "../lib/tauri";
import type { SeriesProfile } from "../types";

interface Props {
  series: SeriesProfile[];
  onUpdated: (series: SeriesProfile[]) => void;
  selectedSeriesId?: string;
  onSelectSeries?: (profile: SeriesProfile | null) => void;
  compact?: boolean;
}

const EMPTY_PROFILE: SeriesProfile = {
  id: "",
  game_name: "",
  title_pattern: "{jogo} #{episodio} - {titulo}",
  game_summary: "",
  hashtags: "",
  last_episode: 0,
  context_prompt: "",
  cover_path: "",
};

export function SeriesPage({
  series,
  onUpdated,
  selectedSeriesId,
  onSelectSeries,
  compact = false,
}: Props) {
  const [editing, setEditing] = useState<SeriesProfile>(EMPTY_PROFILE);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generatingInfo, setGeneratingInfo] = useState(false);
  const [coverUrl, setCoverUrl] = useState("");
  const [downloadingCover, setDownloadingCover] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const isEditingExisting = Boolean(editing.id);

  const previewTitle = editing.title_pattern
    .replace("{jogo}", editing.game_name || "Nome do Jogo")
    .replace("{episodio}", String((editing.last_episode || 0) + 1))
    .replace("{titulo}", "Começando a aventura");

  const handleAutoFillWithGemini = async () => {
    if (!editing.game_name.trim()) return;
    setGeneratingInfo(true);
    setAiError(null);
    try {
      const info = await api.generateSeriesInfo(editing.game_name.trim());
      setEditing((prev) => ({
        ...prev,
        game_summary: info.game_summary || prev.game_summary,
        hashtags: info.hashtags || prev.hashtags,
        context_prompt: info.context_prompt || prev.context_prompt,
      }));
    } catch (err) {
      setAiError(String(err));
    } finally {
      setGeneratingInfo(false);
    }
  };

  const handleSave = async () => {
    const gameName = editing.game_name.trim();
    if (!gameName) return;
    setSaving(true);
    setAiError(null);
    try {
      let profileToSave: SeriesProfile = {
        ...editing,
        game_name: gameName,
        title_pattern: editing.title_pattern.trim() || "{jogo} #{episodio} - {titulo}",
      };

      // Ao criar uma nova série, gera automaticamente explicação, hashtags e contexto via Gemini
      if (!isEditingExisting) {
        const info = await api.generateSeriesInfo(gameName);
        profileToSave = {
          ...profileToSave,
          game_summary: info.game_summary || "",
          hashtags: info.hashtags || "",
          context_prompt: info.context_prompt || "",
        };
      }

      const data = await api.upsertSeries(profileToSave);
      onUpdated(data.series);
      if (!isEditingExisting && onSelectSeries && data.series.length > 0) {
        onSelectSeries(data.series[data.series.length - 1]);
      }
      setEditing(EMPTY_PROFILE);
      setFormOpen(false);
    } catch (err) {
      setAiError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handlePickCover = async () => {
    const picked = await api.pickImageFiles(false);
    if (!picked[0]) return;
    setDownloadingCover(true);
    setAiError(null);
    try {
      const saved = await api.saveSeriesCover(picked[0]);
      setEditing((prev) => ({ ...prev, cover_path: saved }));
    } catch (err) {
      setAiError(String(err));
    } finally {
      setDownloadingCover(false);
    }
  };

  const handleDownloadCoverUrl = async () => {
    const url = coverUrl.trim();
    if (!url) return;
    setDownloadingCover(true);
    setAiError(null);
    try {
      const saved = await api.saveSeriesCover(url);
      setEditing((prev) => ({ ...prev, cover_path: saved }));
      setCoverUrl("");
    } catch (err) {
      setAiError(String(err));
    } finally {
      setDownloadingCover(false);
    }
  };

  const handleDelete = async (id: string) => {
    const data = await api.deleteSeries(id);
    onUpdated(data.series);
    if (editing.id === id) setEditing(EMPTY_PROFILE);
  };

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className={compact ? "text-sm font-semibold text-zinc-200" : "text-xl font-bold text-white"}>
              {compact ? "Série" : "Perfis de Série"}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditing(EMPTY_PROFILE);
              setCoverUrl("");
              setAiError(null);
              setFormOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
          >
            <Plus className="w-3.5 h-3.5" />
            Nova série
          </button>
        </div>

        <div className="space-y-2">
          {onSelectSeries && (
            <div
              onClick={() => onSelectSeries(null)}
              className={`rounded-xl border px-3.5 py-2.5 transition cursor-pointer ${
                selectedSeriesId === ""
                  ? "border-emerald-500 bg-emerald-950/20"
                  : "border-zinc-800 bg-zinc-900/70 hover:border-zinc-700"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Gamepad2
                    className={`w-4 h-4 ${
                      selectedSeriesId === "" ? "text-emerald-400" : "text-zinc-500"
                    }`}
                  />
                  <span className="text-sm font-medium text-white">Sem série (vídeo avulso)</span>
                </div>
                {selectedSeriesId === "" && (
                  <span className="h-2 w-2 rounded-full bg-emerald-400" />
                )}
              </div>
            </div>
          )}

          {series.length === 0 ? (
            !compact && (
              <div className="rounded-xl border border-dashed border-zinc-800 p-6 text-center text-sm text-zinc-500">
                Nenhuma série cadastrada ainda.
              </div>
            )
          ) : (
            series.map((item) => {
              const isSelected = selectedSeriesId === item.id;
              return (
              <div
                key={item.id}
                onClick={() => onSelectSeries?.(item)}
                className={`group rounded-xl border px-3.5 py-2.5 transition ${
                  onSelectSeries ? "cursor-pointer" : ""
                } ${
                  isSelected
                    ? "border-emerald-500 bg-emerald-950/20"
                    : editing.id === item.id && formOpen
                      ? "border-indigo-500 bg-indigo-950/20"
                      : "border-zinc-800 bg-zinc-900/70 hover:border-zinc-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.cover_path ? (
                      <img
                        src={api.toAssetUrl(item.cover_path)}
                        alt={item.game_name}
                        className="h-9 w-9 shrink-0 rounded-lg border border-zinc-700 object-cover"
                      />
                    ) : (
                      <Gamepad2
                        className={`w-4 h-4 shrink-0 ${
                          isSelected ? "text-emerald-400" : "text-indigo-400"
                        }`}
                      />
                    )}
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-white truncate">
                        {item.game_name}
                      </div>
                      {!compact && (
                        <div className="text-xs text-zinc-400 truncate">
                          Último ep: #{item.last_episode} · {item.title_pattern}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(item);
                        setCoverUrl("");
                        setAiError(null);
                        setFormOpen(true);
                      }}
                      className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                      title="Editar"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(item.id)}
                      className="rounded-md p-1.5 text-zinc-400 hover:bg-rose-950 hover:text-rose-400"
                      title="Excluir"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    {isSelected && (
                      <span className="ml-1 h-2 w-2 rounded-full bg-emerald-400" />
                    )}
                  </div>
                </div>
                {!compact && item.game_summary && (
                  <p className="mt-2 line-clamp-2 text-xs text-zinc-400">{item.game_summary}</p>
                )}
                {!compact && item.hashtags && (
                  <p className="mt-1 text-[11px] text-indigo-400 truncate">{item.hashtags}</p>
                )}
              </div>
              );
            })
          )}
        </div>
      </div>

      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setFormOpen(false)}
        >
          <div
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-white">
                {isEditingExisting ? `Editar: ${editing.game_name}` : "Nova Série"}
              </h3>
              <div className="flex items-center gap-2">
                {isEditingExisting && (
                  <button
                    type="button"
                    onClick={handleAutoFillWithGemini}
                    disabled={generatingInfo || !editing.game_name.trim()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600/20 border border-indigo-500/40 px-2.5 py-1 text-xs font-medium text-indigo-300 hover:bg-indigo-600/30 disabled:opacity-50"
                  >
                    {generatingInfo ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    Regerar com Gemini
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2 space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">Nome do Jogo</label>
              <input
                type="text"
                value={editing.game_name}
                onChange={(e) => setEditing({ ...editing, game_name: e.target.value })}
                placeholder="Ex: Queen's Domain"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">Último Episódio Publicado</label>
              <input
                type="number"
                min={0}
                value={editing.last_episode}
                onChange={(e) => setEditing({ ...editing, last_episode: Number(e.target.value) || 0 })}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Padrão de Título</label>
            <input
              type="text"
              value={editing.title_pattern}
              onChange={(e) => setEditing({ ...editing, title_pattern: e.target.value })}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
            />
            <p className="text-xs text-zinc-400">
              Prévia: <span className="font-medium text-indigo-300">{previewTitle}</span>
            </p>
          </div>

          <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
            <div className="flex items-center gap-2.5">
              {editing.cover_path ? (
                <img
                  src={api.toAssetUrl(editing.cover_path)}
                  alt="Capa da série"
                  className="h-10 w-10 shrink-0 rounded-md border border-zinc-700 object-cover"
                />
              ) : (
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-dashed border-zinc-700 text-zinc-500">
                  <ImagePlus className="w-4 h-4" />
                </div>
              )}

              <input
                type="url"
                value={coverUrl}
                onChange={(e) => setCoverUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleDownloadCoverUrl();
                  }
                }}
                placeholder="Cole a URL da imagem ou escolha um arquivo..."
                className="flex-1 min-w-0 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
              />

              {coverUrl.trim() ? (
                <button
                  type="button"
                  onClick={handleDownloadCoverUrl}
                  disabled={downloadingCover}
                  className="rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 shrink-0"
                >
                  {downloadingCover ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Baixar"}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handlePickCover}
                  disabled={downloadingCover}
                  className="rounded-md bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50 shrink-0"
                >
                  Arquivo
                </button>
              )}

              {editing.cover_path && (
                <button
                  type="button"
                  onClick={() => setEditing({ ...editing, cover_path: "" })}
                  className="rounded-md p-1.5 text-zinc-400 hover:bg-rose-950 hover:text-rose-400 shrink-0"
                  title="Remover foto"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {!isEditingExisting ? (
            <p className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-xs text-zinc-400">
              Ao criar a série, o <strong className="text-indigo-300">Gemini</strong> gerará automaticamente a breve explicação do jogo, as hashtags fixas e o prompt de contexto. Depois você poderá editar qualquer campo clicando no lápis ao lado.
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">
                  Breve explicação sobre o jogo (usada na descrição do YouTube)
                </label>
                <textarea
                  rows={3}
                  value={editing.game_summary}
                  onChange={(e) => setEditing({ ...editing, game_summary: e.target.value })}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">
                  Hashtags fixas da série (anexadas ao final de todos os episódios)
                </label>
                <input
                  type="text"
                  value={editing.hashtags || ""}
                  onChange={(e) => setEditing({ ...editing, hashtags: e.target.value })}
                  placeholder="Ex: #QueensDomain #GameplayPTBR #RPG #IndieGame"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">
                  Prompt de contexto / nomes próprios (melhora Whisper e Gemini)
                </label>
                <input
                  type="text"
                  value={editing.context_prompt}
                  onChange={(e) => setEditing({ ...editing, context_prompt: e.target.value })}
                  placeholder="Ex: nomes de NPCs, armas, bosses ou gírias do canal"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </>
          )}

          {aiError && (
            <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3.5 py-2 text-xs text-rose-300">
              {aiError}
            </div>
          )}

          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !editing.game_name.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isEditingExisting ? (
              <Save className="w-4 h-4" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            {saving
              ? isEditingExisting
                ? "Salvando..."
                : "Gerando detalhes com Gemini..."
              : isEditingExisting
              ? "Atualizar Série"
              : "Criar Série com Gemini"}
          </button>
        </div>
      </div>
      )}
    </div>
  );
}
