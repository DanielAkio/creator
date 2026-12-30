import { useEffect, useRef, useState } from "react";
import { Check, Copy, Gamepad2, ImagePlus, Loader2, Pencil, Plus, Sparkles, Trash2, X } from "lucide-react";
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
  youtube_tags: "",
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
  const [copiedTags, setCopiedTags] = useState(false);
  const [autoSaveState, setAutoSaveState] = useState<"idle" | "saving" | "saved">("idle");

  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const editingRef = useRef<SeriesProfile>(editing);
  editingRef.current = editing;

  const isEditingExisting = Boolean(editing.id);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const previewTitle = editing.title_pattern
    .replace("{jogo}", editing.game_name || "Nome do Jogo")
    .replace("{episodio}", "1")
    .replace("{titulo}", "Começando a aventura");

  const persistExistingProfile = async (profile: SeriesProfile) => {
    const gameName = profile.game_name.trim();
    if (!profile.id || !gameName) return;
    setAutoSaveState("saving");
    setAiError(null);
    try {
      const normalized: SeriesProfile = {
        ...profile,
        game_name: gameName,
        title_pattern: profile.title_pattern.trim() || "{jogo} #{episodio} - {titulo}",
      };
      const data = await api.upsertSeries(normalized);
      onUpdated(data.series);
      dirtyRef.current = false;
      setAutoSaveState("saved");
    } catch (err) {
      setAutoSaveState("idle");
      setAiError(String(err));
    }
  };

  const updateEditing = (patch: Partial<SeriesProfile>, immediate = false) => {
    const next = { ...editingRef.current, ...patch };
    editingRef.current = next;
    setEditing(next);

    if (!next.id) return;
    dirtyRef.current = true;
    setAutoSaveState("idle");
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (immediate) {
      void persistExistingProfile(next);
    } else {
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void persistExistingProfile(editingRef.current);
      }, 400);
    }
  };

  const handleCloseModal = () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (isEditingExisting && dirtyRef.current && editingRef.current.game_name.trim()) {
      void persistExistingProfile(editingRef.current);
    }
    setAutoSaveState("idle");
    setFormOpen(false);
  };

  const handleAutoFillWithGemini = async () => {
    const current = editingRef.current;
    if (!current.game_name.trim()) return;
    setGeneratingInfo(true);
    setAiError(null);
    try {
      const info = await api.generateSeriesInfo(current.game_name.trim());
      const next: SeriesProfile = {
        ...editingRef.current,
        game_summary: info.game_summary || editingRef.current.game_summary,
        hashtags: info.hashtags || editingRef.current.hashtags,
        youtube_tags: info.youtube_tags || editingRef.current.youtube_tags,
        context_prompt: info.context_prompt || editingRef.current.context_prompt,
        cover_path: editingRef.current.cover_path || info.cover_path || "",
      };
      editingRef.current = next;
      setEditing(next);
      if (next.id) {
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        await persistExistingProfile(next);
      }
    } catch (err) {
      setAiError(String(err));
    } finally {
      setGeneratingInfo(false);
    }
  };

  const handleCreateSeries = async () => {
    const gameName = editing.game_name.trim();
    if (!gameName) return;
    setSaving(true);
    setAiError(null);
    try {
      const info = await api.generateSeriesInfo(gameName);
      const profileToSave: SeriesProfile = {
        ...editing,
        game_name: gameName,
        title_pattern: editing.title_pattern.trim() || "{jogo} #{episodio} - {titulo}",
        game_summary: info.game_summary || "",
        hashtags: info.hashtags || "",
        youtube_tags: info.youtube_tags || "",
        context_prompt: info.context_prompt || "",
        cover_path: editing.cover_path || info.cover_path || "",
      };

      const data = await api.upsertSeries(profileToSave);
      onUpdated(data.series);
      if (onSelectSeries && data.series.length > 0) {
        onSelectSeries(data.series[data.series.length - 1]);
      }
      setEditing(EMPTY_PROFILE);
      dirtyRef.current = false;
      setAutoSaveState("idle");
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
      updateEditing({ cover_path: saved }, true);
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
      updateEditing({ cover_path: saved }, true);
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
                          {item.title_pattern}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(item);
                        dirtyRef.current = false;
                        setAutoSaveState("idle");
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
                {!compact && item.youtube_tags && (
                  <p className="mt-0.5 text-[11px] text-emerald-400/90 truncate">{item.youtube_tags}</p>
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
          onClick={handleCloseModal}
        >
          <div
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <h3 className="text-base font-semibold text-white truncate">
                  {isEditingExisting ? `Editar: ${editing.game_name}` : "Nova Série"}
                </h3>
                {isEditingExisting && autoSaveState === "saving" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300 shrink-0">
                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    Salvando...
                  </span>
                )}
                {isEditingExisting && autoSaveState === "saved" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-950/60 border border-emerald-800/70 px-2 py-0.5 text-[10px] text-emerald-300 shrink-0">
                    <Check className="w-2.5 h-2.5" />
                    Salvo
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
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
                  onClick={handleCloseModal}
                  className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Nome do Jogo</label>
            <input
              type="text"
              value={editing.game_name}
              onChange={(e) => updateEditing({ game_name: e.target.value })}
              placeholder="Ex: Queen's Domain"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Padrão de Título</label>
            <input
              type="text"
              value={editing.title_pattern}
              onChange={(e) => updateEditing({ title_pattern: e.target.value })}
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
                  onClick={() => updateEditing({ cover_path: "" }, true)}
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
              Ao criar a série, o <strong className="text-indigo-300">Gemini</strong> gerará automaticamente a breve explicação do jogo, as hashtags fixas, as tags de busca do YouTube, o prompt de contexto e buscará a <strong className="text-indigo-300">imagem oficial na Steam</strong> (caso você não escolha uma capa). Depois você poderá editar qualquer campo clicando no lápis ao lado.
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
                  onChange={(e) => updateEditing({ game_summary: e.target.value })}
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
                  onChange={(e) => updateEditing({ hashtags: e.target.value })}
                  placeholder="Ex: #QueensDomain #GameplayPTBR #RPG #IndieGame"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-zinc-300">
                    Tags de busca do YouTube (da série) ({(editing.youtube_tags || "").length}/500)
                  </label>
                  <button
                    type="button"
                    disabled={!(editing.youtube_tags || "").trim()}
                    onClick={async () => {
                      await navigator.clipboard.writeText(editing.youtube_tags || "");
                      setCopiedTags(true);
                      setTimeout(() => setCopiedTags(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                  >
                    {copiedTags ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedTags ? "Copiado" : "Copiar"}
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={editing.youtube_tags || ""}
                  onChange={(e) => updateEditing({ youtube_tags: e.target.value })}
                  placeholder="Ex: Queen's Domain, gameplay pt-br, rpg, série..."
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">
                  Prompt de contexto / nomes próprios (melhora Whisper e Gemini)
                </label>
                <input
                  type="text"
                  value={editing.context_prompt}
                  onChange={(e) => updateEditing({ context_prompt: e.target.value })}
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

          {!isEditingExisting && (
            <button
              type="button"
              onClick={handleCreateSeries}
              disabled={saving || !editing.game_name.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              {saving ? "Gerando detalhes com Gemini..." : "Criar Série com Gemini"}
            </button>
          )}
        </div>
      </div>
      )}
    </div>
  );
}
