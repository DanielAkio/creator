import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Film,
  Image as ImageIcon,
  ListVideo,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  Youtube,
} from "lucide-react";
import { Modal } from "../components/Modal";
import { api, formatTimestamp } from "../lib/tauri";
import type {
  AudioMasterResult,
  GoogleAccountStatus,
  MediaInfo,
  SeriesProfile,
  ThumbnailResult,
  YoutubePlaylist,
  YoutubeSeoResult,
  YoutubeUploadResult,
} from "../types";

const YOUTUBE_CATEGORIES = [
  { id: "20", label: "Jogos (Gaming)" },
  { id: "24", label: "Entretenimento" },
  { id: "22", label: "Pessoas e blogs" },
  { id: "28", label: "Ciência e tecnologia" },
  { id: "27", label: "Educação" },
];

interface Props {
  mediaInfo: MediaInfo | null;
  series: SeriesProfile[];
  selectedSeriesId: string;
  audioResult: AudioMasterResult | null;
  seoResult: YoutubeSeoResult | null;
  thumbnails: ThumbnailResult[];
  youtubeStatus: GoogleAccountStatus | null;
  playlists: YoutubePlaylist[];
  loadingPlaylists: boolean;
  onRefreshPlaylists: () => void;
  onOpenYoutubeSettings: () => void;
  onGoToSeo?: () => void;
  youtubeResult: YoutubeUploadResult | null;
  onYoutubeResultChange: (res: YoutubeUploadResult | null) => void;
  onBusyChange?: (busy: boolean) => void;
}

export function YoutubeUploadPage({
  mediaInfo,
  series,
  selectedSeriesId,
  audioResult,
  seoResult,
  thumbnails,
  youtubeStatus,
  playlists,
  loadingPlaylists,
  onRefreshPlaylists,
  onOpenYoutubeSettings,
  onGoToSeo,
  youtubeResult,
  onYoutubeResultChange,
  onBusyChange,
}: Props) {
  const activeSeries = series.find((s) => s.id === selectedSeriesId) ?? null;

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [selectedThumbPath, setSelectedThumbPath] = useState<string | null>(
    thumbnails[0]?.path ?? null
  );
  const [sendThumbnail, setSendThumbnail] = useState(thumbnails.length > 0);
  const [playlistId, setPlaylistId] = useState(activeSeries?.youtube_playlist_id ?? "");

  // Opções avançadas no modal
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [categoryId, setCategoryId] = useState("20");
  const [language, setLanguage] = useState("pt-BR");
  const [madeForKids, setMadeForKids] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState("Pronto para enviar como Privado.");
  const [error, setError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const lastMediaPathRef = useRef<string | null>(null);

  useEffect(() => {
    onBusyChange?.(uploading);
  }, [uploading, onBusyChange]);

  // Reinicia rascunho ao abrir outro vídeo
  useEffect(() => {
    const curPath = mediaInfo?.path ?? null;
    if (curPath === lastMediaPathRef.current) return;
    lastMediaPathRef.current = curPath;
    setTitle((seoResult?.selected_title ?? "").slice(0, 100));
    setDescription(seoResult?.description ?? "");
    setTags(activeSeries?.youtube_tags ?? "");
    setSelectedThumbPath(thumbnails[0]?.path ?? null);
    setSendThumbnail(thumbnails.length > 0);
    setPlaylistId(activeSeries?.youtube_playlist_id ?? "");
    setError(null);
    setProgress(youtubeResult ? 1 : 0);
    setStatusText(
      youtubeResult
        ? `Enviado como Privado (${youtubeResult.video_id}).`
        : "Pronto para enviar como Privado."
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaInfo?.path]);

  // Sincroniza o título escolhido sempre que mudar na etapa de SEO
  useEffect(() => {
    if (!uploading && seoResult?.selected_title !== undefined) {
      setTitle(seoResult.selected_title.slice(0, 100));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seoResult?.selected_title]);

  // Preenche automaticamente a descrição quando o SEO chega depois de abrir o vídeo
  useEffect(() => {
    if (!description.trim() && seoResult?.description) {
      setDescription(seoResult.description);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seoResult?.description]);

  useEffect(() => {
    if (!tags.trim() && activeSeries?.youtube_tags) {
      setTags(activeSeries.youtube_tags);
    }
    setPlaylistId(activeSeries?.youtube_playlist_id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSeriesId, activeSeries?.youtube_playlist_id, activeSeries?.youtube_tags]);

  useEffect(() => {
    if (thumbnails.length === 0) {
      setSelectedThumbPath(null);
      setSendThumbnail(false);
    } else if (!selectedThumbPath || !thumbnails.some((t) => t.path === selectedThumbPath)) {
      setSelectedThumbPath(thumbnails[0].path);
      setSendThumbnail(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbnails]);

  // Ouve eventos de progresso em tempo real vindos do Rust/Python
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    api
      .onYoutubeUploadEvent((ev) => {
        if (cancelled) return;
        if (ev.type === "status") {
          if (typeof ev.ratio === "number") setProgress(ev.ratio);
          if (ev.message) setStatusText(ev.message);
        } else if (ev.type === "progress") {
          if (typeof ev.ratio === "number") setProgress(ev.ratio);
          if (ev.message) setStatusText(ev.message);
        } else if (ev.type === "done" && ev.data) {
          setUploading(false);
          setProgress(1);
          setError(null);
          setStatusText("Upload concluído! Vídeo salvo como Privado no YouTube.");
          onYoutubeResultChange(ev.data);
        } else if (ev.type === "cancelled") {
          setUploading(false);
          setProgress(0);
          setStatusText(ev.message || "Upload cancelado.");
        } else if (ev.type === "error") {
          setUploading(false);
          setProgress(0);
          setError(ev.message || "Falha ao enviar vídeo para o YouTube.");
          setStatusText("Erro no envio.");
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [onYoutubeResultChange]);

  const isConnected = Boolean(youtubeStatus?.connected);
  const canUpload = Boolean(mediaInfo) && isConnected && title.trim().length > 0 && !uploading;
  const mediaFileName = mediaInfo
    ? mediaInfo.path.split(/[\\/]/).pop() ?? mediaInfo.path
    : null;
  const selectedPlaylist = playlists.find((p) => p.id === playlistId) ?? null;

  const handleStartUpload = async () => {
    if (!mediaInfo || !canUpload) return;
    setUploading(true);
    setProgress(0.01);
    setError(null);
    setStatusText("Iniciando upload para o YouTube...");
    try {
      await api.startYoutubeUpload({
        video_path: mediaInfo.path,
        title: title.trim(),
        description,
        tags,
        category_id: categoryId,
        language,
        made_for_kids: madeForKids,
        thumbnail_path: sendThumbnail ? selectedThumbPath : null,
        playlist_id: playlistId || null,
        playlist_title: selectedPlaylist?.title ?? null,
      });
    } catch (err) {
      setUploading(false);
      setProgress(0);
      setError(String(err));
    }
  };

  const handleCopyLink = async () => {
    if (!youtubeResult?.watch_url) return;
    await navigator.clipboard.writeText(youtubeResult.watch_url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  return (
    <section className="flex flex-col space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/70 p-5">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Youtube className="h-4 w-4 shrink-0 text-rose-500" />
          <h2 className="truncate text-base font-bold text-white">Publicar no YouTube</h2>
          {youtubeResult && !uploading && (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setOptionsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
            title="Configurações de envio"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Ajustes</span>
          </button>

          {!uploading ? (
            <button
              type="button"
              onClick={() => void handleStartUpload()}
              disabled={!canUpload}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              {youtubeResult ? "Reenviar como Privado" : "Enviar como Privado"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void api.cancelYoutubeUpload()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-800 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
            >
              <Square className="h-3.5 w-3.5" />
              Cancelar envio
            </button>
          )}
        </div>
      </div>

      {/* Banner de conta desconectada */}
      {!isConnected && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/50 bg-amber-950/20 px-4 py-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              Conecte sua Conta Google (YouTube + Drive) para subir o vídeo, thumbnail, adicionar à
              playlist e sincronizar suas séries na nuvem.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenYoutubeSettings}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
          >
            <Youtube className="h-3.5 w-3.5" />
            Conectar Conta Google
          </button>
        </div>
      )}

      {/* Barra de Progresso */}
      {(uploading || youtubeResult || progress > 0) && (
        <div className="space-y-1">
          <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className={`h-full transition-all duration-300 ${
                youtubeResult && !uploading ? "bg-emerald-500" : "bg-rose-500"
              }`}
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span className="truncate" title={statusText}>
              {statusText}
            </span>
            <span className="shrink-0 font-mono">{Math.round(progress * 100)}%</span>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3.5 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Card de Sucesso */}
      {youtubeResult && !uploading && (
        <div className="rounded-xl border border-emerald-800/70 bg-emerald-950/25 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span className="truncate">{youtubeResult.title}</span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                <Lock className="h-2.5 w-2.5" />
                Privado
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void api.openPath(youtubeResult.studio_url)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Abrir no YouTube Studio
              </button>
              <button
                type="button"
                onClick={() => void api.openPath(youtubeResult.watch_url)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
              >
                Abrir vídeo
              </button>
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
              >
                {copiedLink ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedLink ? "Copiado" : "Copiar link"}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 text-[11px] text-zinc-300">
            <span>
              ID: <code className="text-emerald-300">{youtubeResult.video_id}</code>
            </span>
            <span>
              Thumbnail:{" "}
              <strong>{youtubeResult.thumbnail_uploaded ? "enviada" : "não enviada"}</strong>
            </span>
            {youtubeResult.playlist_id && (
              <span>
                Playlist:{" "}
                <strong>
                  {youtubeResult.playlist_added
                    ? youtubeResult.playlist_title || youtubeResult.playlist_id
                    : "falha ao adicionar"}
                </strong>
              </span>
            )}
          </div>

          {youtubeResult.thumbnail_warning && (
            <p className="text-[11px] text-amber-300">{youtubeResult.thumbnail_warning}</p>
          )}
          {youtubeResult.playlist_warning && (
            <p className="text-[11px] text-amber-300">{youtubeResult.playlist_warning}</p>
          )}
        </div>
      )}

      {/* Formulário em 2 colunas */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        {/* Esquerda (7 cols): Título, Descrição e Tags */}
        <div className="space-y-4 xl:col-span-7">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-zinc-300">Título do Vídeo</label>
              <div className="flex items-center gap-2">
                {seoResult?.selected_title &&
                  title !== seoResult.selected_title.slice(0, 100) && (
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => setTitle(seoResult.selected_title!.slice(0, 100))}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Puxar do SEO
                    </button>
                  )}
                {onGoToSeo && (seoResult?.titles?.length ?? 0) > 1 && (
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={onGoToSeo}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-indigo-300 hover:bg-zinc-800 hover:text-indigo-200 disabled:opacity-50"
                  >
                    <Sparkles className="h-3 w-3" />
                    Trocar no SEO
                  </button>
                )}
                <span
                  className={`font-mono text-[11px] ${
                    title.length > 100 ? "text-rose-400" : "text-zinc-500"
                  }`}
                >
                  {title.length}/100
                </span>
              </div>
            </div>
            <input
              type="text"
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={uploading}
              placeholder="Escolha ou digite o título do vídeo..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-zinc-300">Descrição</label>
              <div className="flex items-center gap-2">
                {seoResult?.description && (
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => setDescription(seoResult.description)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Puxar do SEO
                  </button>
                )}
                <span className="font-mono text-[11px] text-zinc-500">
                  {description.length}/5000
                </span>
              </div>
            </div>
            <textarea
              rows={8}
              maxLength={5000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={uploading}
              placeholder="Descrição do vídeo..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 text-xs leading-relaxed text-zinc-100 focus:border-indigo-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-zinc-300">Tags</label>
              <div className="flex items-center gap-2">
                {activeSeries?.youtube_tags && (
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => setTags(activeSeries.youtube_tags)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Puxar da Série
                  </button>
                )}
                <span
                  className={`font-mono text-[11px] ${
                    tags.length > 500 ? "text-amber-400" : "text-zinc-500"
                  }`}
                >
                  {tags.length}/500
                </span>
              </div>
            </div>
            <textarea
              rows={2}
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              disabled={uploading}
              placeholder="tag1, tag2, gameplay pt-br..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none disabled:opacity-60"
            />
          </div>
        </div>

        {/* Direita (5 cols): Resumo do Arquivo, Thumbnail, Playlist e Privacidade */}
        <div className="space-y-4 xl:col-span-5">
          {/* Arquivo */}
          <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-300">
              <Film className="h-3.5 w-3.5 text-indigo-400" />
              <span>Arquivo original</span>
            </div>
            {mediaInfo ? (
              <div className="space-y-1 text-xs">
                <div className="truncate font-medium text-white" title={mediaInfo.path}>
                  {mediaFileName}
                </div>
                <div className="text-[11px] text-zinc-400">
                  <span className="font-mono">{formatTimestamp(mediaInfo.duration)}</span>
                  {" · "}
                  {mediaInfo.tracks.length} faixa(s) de áudio (envio direto do `.mkv`)
                </div>
                {audioResult === null && (
                  <p className="pt-1 text-[11px] text-amber-300">
                    Aviso: a masterização de áudio ainda não foi feita para este vídeo.
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">Nenhum vídeo selecionado.</p>
            )}
          </div>

          {/* Thumbnail */}
          <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                <ImageIcon className="h-3.5 w-3.5 text-fuchsia-400" />
                Thumbnail
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-300">
                <input
                  type="checkbox"
                  checked={sendThumbnail}
                  disabled={thumbnails.length === 0 || uploading}
                  onChange={(e) => setSendThumbnail(e.target.checked)}
                  className="rounded accent-indigo-500"
                />
                Enviar thumbnail
              </label>
            </div>

            {selectedThumbPath ? (
              <>
                <img
                  src={api.toAssetUrl(selectedThumbPath)}
                  alt="Thumbnail selecionada"
                  className={`aspect-video w-full rounded-lg border border-zinc-700 object-cover transition ${
                    sendThumbnail ? "opacity-100" : "opacity-40"
                  }`}
                />
                {thumbnails.length > 1 && (
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {thumbnails.map((t) => (
                      <button
                        key={t.path}
                        type="button"
                        disabled={uploading}
                        onClick={() => {
                          setSelectedThumbPath(t.path);
                          setSendThumbnail(true);
                        }}
                        className={`h-12 w-20 shrink-0 overflow-hidden rounded border ${
                          selectedThumbPath === t.path
                            ? "border-indigo-500 ring-2 ring-indigo-500/40"
                            : "border-zinc-700"
                        }`}
                      >
                        <img
                          src={api.toAssetUrl(t.path)}
                          alt="Variação"
                          className="h-full w-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-lg border border-dashed border-zinc-800 p-4 text-center text-xs text-zinc-500">
                Nenhuma thumbnail gerada na Etapa 3.
              </div>
            )}
          </div>

          {/* Playlist */}
          <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                <ListVideo className="h-3.5 w-3.5 text-emerald-400" />
                Playlist
              </span>
              {isConnected && (
                <button
                  type="button"
                  onClick={onRefreshPlaylists}
                  disabled={loadingPlaylists || uploading}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingPlaylists ? "animate-spin" : ""}`} />
                  Atualizar
                </button>
              )}
            </div>

            {isConnected ? (
              <select
                value={playlistId}
                disabled={uploading}
                onChange={(e) => setPlaylistId(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
              >
                <option value="">Não adicionar a uma playlist</option>
                {playlists.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.title} ({pl.item_count} vídeo{pl.item_count === 1 ? "" : "s"})
                  </option>
                ))}
                {playlistId && !playlists.some((pl) => pl.id === playlistId) && (
                  <option value={playlistId}>Playlist da série ({playlistId})</option>
                )}
              </select>
            ) : (
              <p className="text-[11px] text-zinc-500">
                Conecte o YouTube para escolher uma playlist.
              </p>
            )}
          </div>

          {/* Nota de privacidade */}
          <div className="flex items-start gap-2.5 rounded-xl border border-zinc-800 bg-zinc-950/50 p-3.5 text-[11px] leading-relaxed text-zinc-400">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <p>
              O vídeo será enviado como <strong className="text-zinc-200">Privado</strong>. Ao
              finalizar, clique em <strong className="text-zinc-200">Abrir no YouTube Studio</strong>{" "}
              para revisar e publicar ou agendar.
            </p>
          </div>
        </div>
      </div>

      {/* Modal de Configurações de Envio */}
      <Modal
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        title="Configurações de Envio"
        subtitle="Categoria, idioma e público do vídeo no YouTube"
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
        <div className="space-y-4 text-xs">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Categoria do YouTube</label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            >
              {YOUTUBE_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Idioma padrão</label>
            <input
              type="text"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              placeholder="pt-BR"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 text-zinc-200">
            <input
              type="checkbox"
              checked={madeForKids}
              onChange={(e) => setMadeForKids(e.target.checked)}
              className="rounded accent-indigo-500"
            />
            <div>
              <div className="font-medium">Conteúdo para crianças</div>
              <div className="text-[11px] text-zinc-500">
                Normalmente desmarcado para gameplays em geral.
              </div>
            </div>
          </label>

          <button
            type="button"
            onClick={() => {
              setOptionsOpen(false);
              onOpenYoutubeSettings();
            }}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
          >
            {loadingPlaylists ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Youtube className="h-3.5 w-3.5 text-rose-400" />
            )}
            Gerenciar Conta Google (YouTube + Drive)
          </button>
        </div>
      </Modal>
    </section>
  );
}
