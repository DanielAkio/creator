import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Gamepad2,
  ImagePlus,
  ListVideo,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../lib/tauri";
import type { SeriesProfile, YoutubePlaylist } from "../types";
import { Modal } from "./Modal";

interface SeriesModalProps {
  open: boolean;
  onClose: () => void;
  series: SeriesProfile[];
  selectedSeriesId?: string;
  initialMode?: "list" | "create";
  onUpdated: (series: SeriesProfile[]) => void;
  onSelectSeries?: (profile: SeriesProfile) => void;
  youtubeConnected?: boolean;
  playlists?: YoutubePlaylist[];
  loadingPlaylists?: boolean;
  onRefreshPlaylists?: () => void;
  onPlaylistCreated?: (playlist: YoutubePlaylist) => void;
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
  youtube_playlist_id: "",
};

export function SeriesModal({
  open,
  onClose,
  series,
  selectedSeriesId,
  initialMode = "list",
  onUpdated,
  onSelectSeries,
  youtubeConnected = false,
  playlists = [],
  loadingPlaylists = false,
  onRefreshPlaylists,
  onPlaylistCreated,
}: SeriesModalProps) {
  const [view, setView] = useState<"list" | "form">("list");
  const [editing, setEditing] = useState<SeriesProfile>(EMPTY_PROFILE);
  const [saving, setSaving] = useState(false);
  const [saveStage, setSaveStage] = useState("");
  const [createPlaylistOnYouTube, setCreatePlaylistOnYouTube] = useState(true);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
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
    if (open) {
      setView(initialMode === "create" ? "form" : "list");
      setEditing(EMPTY_PROFILE);
      setCoverUrl("");
      setAiError(null);
      setAutoSaveState("idle");
      setCreatePlaylistOnYouTube(true);
      setSaveStage("");
      dirtyRef.current = false;
    } else if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, [open, initialMode]);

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

  const flushPendingSave = () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (isEditingExisting && dirtyRef.current && editingRef.current.game_name.trim()) {
      void persistExistingProfile(editingRef.current);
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

  const handleClose = () => {
    flushPendingSave();
    setAutoSaveState("idle");
    onClose();
  };

  const handleBackToList = () => {
    flushPendingSave();
    setAutoSaveState("idle");
    setAiError(null);
    setView("list");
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

  const handleCreatePlaylistNow = async () => {
    const current = editingRef.current;
    const gameName = current.game_name.trim();
    if (!gameName || creatingPlaylist) return;
    setCreatingPlaylist(true);
    setAiError(null);
    try {
      const createdPlaylist = await api.createYoutubePlaylist({
        title: gameName,
        description: current.game_summary.trim(),
        privacy_status: "public",
      });
      onPlaylistCreated?.(createdPlaylist);
      updateEditing({ youtube_playlist_id: createdPlaylist.id }, true);
    } catch (err) {
      setAiError(`Falha ao criar playlist no YouTube: ${String(err)}`);
    } finally {
      setCreatingPlaylist(false);
    }
  };

  const handleCreateSeries = async () => {
    const gameName = editing.game_name.trim();
    if (!gameName) return;
    setSaving(true);
    setSaveStage("Gerando detalhes com Gemini...");
    setAiError(null);
    try {
      const info = await api.generateSeriesInfo(gameName);
      const profileToSave: SeriesProfile = {
        ...editing,
        game_name: gameName,
        title_pattern: "{jogo} #{episodio} - {titulo}",
        game_summary: info.game_summary || "",
        hashtags: info.hashtags || "",
        youtube_tags: info.youtube_tags || "",
        context_prompt: info.context_prompt || "",
        cover_path: info.cover_path || "",
      };

      let playlistError: string | null = null;
      if (youtubeConnected && createPlaylistOnYouTube) {
        setSaveStage("Criando playlist pública no YouTube...");
        try {
          const createdPlaylist = await api.createYoutubePlaylist({
            title: gameName,
            description: info.game_summary || "",
            privacy_status: "public",
          });
          profileToSave.youtube_playlist_id = createdPlaylist.id;
          onPlaylistCreated?.(createdPlaylist);
        } catch (err) {
          playlistError = String(err);
        }
      }

      const data = await api.upsertSeries(profileToSave);
      onUpdated(data.series);
      const created = data.series[data.series.length - 1];
      if (created && onSelectSeries) {
        onSelectSeries(created);
      }
      dirtyRef.current = false;
      setAutoSaveState("idle");

      if (playlistError && created) {
        setEditing(created);
        setAiError(
          `Série criada, mas falhou ao criar a playlist no YouTube: ${playlistError}`
        );
        return;
      }

      setEditing(EMPTY_PROFILE);
      if (initialMode === "create") {
        onClose();
      } else {
        setView("list");
      }
    } catch (err) {
      setAiError(String(err));
    } finally {
      setSaving(false);
      setSaveStage("");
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

  const modalTitle =
    view === "list"
      ? "Gerenciar Séries"
      : isEditingExisting
        ? `Editar: ${editing.game_name}`
        : "Nova Série";

  const headerActions =
    view === "list" ? (
      <button
        type="button"
        onClick={() => {
          setEditing(EMPTY_PROFILE);
          setCoverUrl("");
          setAiError(null);
          setCreatePlaylistOnYouTube(true);
          setView("form");
        }}
        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
      >
        <Plus className="w-3.5 h-3.5" />
        Nova série
      </button>
    ) : (
      <div className="flex items-center gap-2">
        {isEditingExisting && autoSaveState === "saving" && (
          <span className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300">
            <Loader2 className="w-2.5 h-2.5 animate-spin" />
            Salvando...
          </span>
        )}
        {isEditingExisting && autoSaveState === "saved" && (
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-800/70 bg-emerald-950/60 px-2 py-0.5 text-[10px] text-emerald-300">
            <Check className="w-2.5 h-2.5" />
            Salvo
          </span>
        )}
        {isEditingExisting && (
          <button
            type="button"
            onClick={handleAutoFillWithGemini}
            disabled={generatingInfo || !editing.game_name.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-600/20 px-2.5 py-1.5 text-xs font-medium text-indigo-300 hover:bg-indigo-600/30 disabled:opacity-50"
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
          onClick={handleBackToList}
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Lista
        </button>
      </div>
    );

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={modalTitle}
      subtitle={
        view === "list"
          ? `${series.length} série(s) cadastrada(s)`
          : isEditingExisting
            ? "Alterações são salvas automaticamente"
            : "O Gemini preenche resumo, hashtags, tags e capa automaticamente"
      }
      size="lg"
      headerActions={headerActions}
    >
      {view === "list" ? (
        <div className="space-y-2.5">
          {series.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 p-8 text-center space-y-3">
              <Gamepad2 className="mx-auto h-7 w-7 text-zinc-600" />
              <p className="text-sm text-zinc-400">Nenhuma série cadastrada ainda.</p>
              <button
                type="button"
                onClick={() => {
                  setEditing(EMPTY_PROFILE);
                  setCoverUrl("");
                  setAiError(null);
                  setCreatePlaylistOnYouTube(true);
                  setView("form");
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                <Plus className="w-3.5 h-3.5" />
                Criar primeira série
              </button>
            </div>
          ) : (
            series.map((item) => {
              const isSelected = selectedSeriesId === item.id;
              return (
                <div
                  key={item.id}
                  className={`rounded-xl border p-3.5 transition ${
                    isSelected
                      ? "border-emerald-500/80 bg-emerald-950/20"
                      : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      {item.cover_path ? (
                        <img
                          src={api.toAssetUrl(item.cover_path)}
                          alt={item.game_name}
                          className="h-12 w-12 shrink-0 rounded-lg border border-zinc-700 object-cover"
                        />
                      ) : (
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900">
                          <Gamepad2 className="h-5 w-5 text-indigo-400" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate text-sm font-semibold text-white">
                            {item.game_name}
                          </h3>
                          {isSelected && (
                            <span className="shrink-0 rounded-full border border-emerald-700/70 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                              Selecionada
                            </span>
                          )}
                        </div>
                        <p className="truncate text-[11px] text-zinc-400">
                          {item.title_pattern}
                        </p>
                        {item.game_summary && (
                          <p className="mt-1.5 line-clamp-2 text-xs text-zinc-400">
                            {item.game_summary}
                          </p>
                        )}
                        {item.hashtags && (
                          <p className="mt-1 truncate text-[11px] text-indigo-400">
                            {item.hashtags}
                          </p>
                        )}
                        {item.youtube_tags && (
                          <p className="mt-0.5 truncate text-[11px] text-emerald-400/90">
                            {item.youtube_tags}
                          </p>
                        )}
                        {item.youtube_playlist_id && (
                          <p className="mt-1 inline-flex max-w-full items-center gap-1 truncate text-[11px] text-rose-300/90">
                            <ListVideo className="h-3 w-3 shrink-0" />
                            <span className="truncate">
                              {playlists.find((p) => p.id === item.youtube_playlist_id)?.title ||
                                item.youtube_playlist_id}
                            </span>
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {onSelectSeries && !isSelected && (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectSeries(item);
                            onClose();
                          }}
                          className="rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:border-emerald-500 hover:text-emerald-300"
                        >
                          Selecionar
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(item);
                          dirtyRef.current = false;
                          setAutoSaveState("idle");
                          setCoverUrl("");
                          setAiError(null);
                          setView("form");
                        }}
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                        title="Editar"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(item.id)}
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-950 hover:text-rose-400"
                        title="Excluir"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Nome do Jogo</label>
            <input
              type="text"
              autoFocus={!isEditingExisting}
              value={editing.game_name}
              onChange={(e) => updateEditing({ game_name: e.target.value })}
              onKeyDown={(e) => {
                if (!isEditingExisting && e.key === "Enter" && !saving && editing.game_name.trim()) {
                  e.preventDefault();
                  void handleCreateSeries();
                }
              }}
              placeholder="Ex: Queen's Domain"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {!isEditingExisting && (
            <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
              {youtubeConnected ? (
                <>
                  <label className="flex cursor-pointer items-start gap-2.5 text-xs text-zinc-200">
                    <input
                      type="checkbox"
                      checked={createPlaylistOnYouTube}
                      disabled={saving}
                      onChange={(e) => setCreatePlaylistOnYouTube(e.target.checked)}
                      className="mt-0.5 rounded accent-indigo-500"
                    />
                    <span className="space-y-0.5">
                      <span className="flex items-center gap-1.5 font-medium text-white">
                        <ListVideo className="h-3.5 w-3.5 text-rose-400" />
                        Criar playlist pública no YouTube automaticamente
                      </span>
                      <span className="block text-[11px] text-zinc-400">
                        Usa o nome do jogo e a descrição do Gemini e vincula todos os episódios
                        desta série.
                      </span>
                    </span>
                  </label>

                  {!createPlaylistOnYouTube && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-medium text-zinc-400">
                          Ou vincule a uma playlist existente (opcional)
                        </label>
                        {onRefreshPlaylists && (
                          <button
                            type="button"
                            onClick={onRefreshPlaylists}
                            disabled={loadingPlaylists || saving}
                            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${loadingPlaylists ? "animate-spin" : ""}`}
                            />
                            Atualizar
                          </button>
                        )}
                      </div>
                      <select
                        value={editing.youtube_playlist_id || ""}
                        disabled={saving}
                        onChange={(e) =>
                          updateEditing({ youtube_playlist_id: e.target.value })
                        }
                        className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
                      >
                        <option value="">Nenhuma playlist</option>
                        {playlists.map((pl) => (
                          <option key={pl.id} value={pl.id}>
                            {pl.title} ({pl.item_count} vídeo{pl.item_count === 1 ? "" : "s"})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-[11px] text-zinc-500">
                  Conecte sua conta do YouTube nas Configurações para criar e vincular uma playlist
                  pública automaticamente.
                </p>
              )}
            </div>
          )}

          {isEditingExisting && (
            <>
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
                        void handleDownloadCoverUrl();
                      }
                    }}
                    placeholder="Cole a URL da imagem ou escolha um arquivo..."
                    className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
                  />

                  {coverUrl.trim() ? (
                    <button
                      type="button"
                      onClick={() => void handleDownloadCoverUrl()}
                      disabled={downloadingCover}
                      className="shrink-0 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      {downloadingCover ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        "Baixar"
                      )}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handlePickCover()}
                      disabled={downloadingCover}
                      className="shrink-0 rounded-md bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                    >
                      Arquivo
                    </button>
                  )}

                  {editing.cover_path && (
                    <button
                      type="button"
                      onClick={() => updateEditing({ cover_path: "" }, true)}
                      className="shrink-0 rounded-md p-1.5 text-zinc-400 hover:bg-rose-950 hover:text-rose-400"
                      title="Remover foto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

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
                  Prompt de contexto / nomes próprios (melhora transcrição e Gemini)
                </label>
                <input
                  type="text"
                  value={editing.context_prompt}
                  onChange={(e) => updateEditing({ context_prompt: e.target.value })}
                  placeholder="Ex: nomes de NPCs, armas, bosses ou gírias do canal"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-zinc-300">
                    Playlist padrão do YouTube (opcional)
                  </label>
                  {youtubeConnected && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCreatePlaylistNow()}
                        disabled={creatingPlaylist || !editing.game_name.trim()}
                        className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-600/15 px-2 py-0.5 text-[11px] font-medium text-rose-300 hover:bg-rose-600/25 disabled:opacity-50"
                      >
                        {creatingPlaylist ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Plus className="h-3 w-3" />
                        )}
                        Criar playlist pública
                      </button>
                      {onRefreshPlaylists && (
                        <button
                          type="button"
                          onClick={onRefreshPlaylists}
                          disabled={loadingPlaylists}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${loadingPlaylists ? "animate-spin" : ""}`}
                          />
                          Atualizar
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {youtubeConnected ? (
                  <select
                    value={editing.youtube_playlist_id || ""}
                    onChange={(e) =>
                      updateEditing({ youtube_playlist_id: e.target.value }, true)
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="">Nenhuma playlist</option>
                    {playlists.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        {pl.title} ({pl.item_count} vídeo{pl.item_count === 1 ? "" : "s"})
                      </option>
                    ))}
                    {editing.youtube_playlist_id &&
                      !playlists.some((pl) => pl.id === editing.youtube_playlist_id) && (
                        <option value={editing.youtube_playlist_id}>
                          Playlist salva ({editing.youtube_playlist_id})
                        </option>
                      )}
                  </select>
                ) : (
                  <p className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 px-3 py-2 text-[11px] text-zinc-500">
                    Conecte sua conta do YouTube nas Configurações para vincular uma playlist.
                  </p>
                )}
              </div>
            </>
          )}

          {aiError && (
            <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3.5 py-2 text-xs text-rose-300">
              {aiError}
            </div>
          )}

          {!isEditingExisting && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void handleCreateSeries()}
                disabled={saving || !editing.game_name.trim()}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                {saving ? saveStage || "Gerando detalhes com Gemini..." : "Criar Série com Gemini"}
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
