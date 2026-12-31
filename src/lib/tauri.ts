import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppData,
  AppSettings,
  AudioMasterResult,
  AudioPreset,
  AudioPreviewPair,
  DriveSyncResponse,
  EpisodeFilesScan,
  ExtractedFrame,
  GoogleAccountStatus,
  HighlightMoment,
  LocalDriveSyncState,
  MediaInfo,
  ScannedFrame,
  SeriesProfile,
  ThumbnailResult,
  TranscriptSegment,
  YoutubeEpisodeEstimate,
  YoutubePlaylist,
  YoutubeSeoResult,
  YoutubeUploadEvent,
} from "../types";

export const api = {
  getAppData: () => invoke<AppData>("get_app_data"),
  saveSettings: (settings: AppSettings) =>
    invoke<AppData>("save_settings", { settings }),
  upsertSeries: (profile: SeriesProfile) =>
    invoke<AppData>("upsert_series", { profile }),
  deleteSeries: (id: string) => invoke<AppData>("delete_series", { id }),
  saveSeriesCover: (sourcePath: string) =>
    invoke<string>("save_series_cover_cmd", { sourcePath }),
  addFaceRef: (sourcePath: string) =>
    invoke<AppData>("add_face_ref_cmd", { sourcePath }),
  removeFaceRef: (path: string) =>
    invoke<AppData>("remove_face_ref_cmd", { path }),
  addFaceExpression: (label: string, sourcePath: string) =>
    invoke<AppData>("add_face_expression_cmd", { label, sourcePath }),
  renameFaceExpression: (id: string, label: string) =>
    invoke<AppData>("rename_face_expression_cmd", { id, label }),
  removeFaceExpression: (id: string) =>
    invoke<AppData>("remove_face_expression_cmd", { id }),

  probeMedia: (mediaPath: string) =>
    invoke<MediaInfo>("probe_media_cmd", { mediaPath }),
  scanEpisodeFiles: (mediaPath: string) =>
    invoke<EpisodeFilesScan>("scan_episode_files_cmd", { mediaPath }),
  extractVideoFrame: (mediaPath: string, timestampSec: number) =>
    invoke<string>("extract_video_frame_cmd", { mediaPath, timestampSec }),
  importThumbnailReference: (mediaPath: string, sourcePath: string) =>
    invoke<string>("import_thumbnail_reference_cmd", { mediaPath, sourcePath }),
  deleteThumbnailFile: (mediaPath: string, filePath: string) =>
    invoke<void>("delete_thumbnail_file_cmd", { mediaPath, filePath }),
  openThumbnailDir: (mediaPath: string) =>
    invoke<string>("open_thumbnail_dir_cmd", { mediaPath }),
  copyFile: (source: string, destination: string) =>
    invoke<string>("copy_file_cmd", { source, destination }),
  prepareAudioPreview: (
    mediaPath: string,
    trackNumber: number,
    startSec: number,
    durationSec = 30
  ) =>
    invoke<string>("prepare_audio_preview_cmd", {
      mediaPath,
      trackNumber,
      startSec,
      durationSec,
    }),

  saveTextFile: (path: string, content: string) =>
    invoke<string>("save_text_file_cmd", { path, content }),
  readTextFile: (path: string) =>
    invoke<string>("read_text_file_cmd", { path }),
  openPath: (path: string) => invoke<void>("open_path_cmd", { path }),

  startTranscription: (req: {
    media_path: string;
    track_number: number;
    vad_filter: boolean;
    prompt: string;
  }) => invoke<void>("start_transcription_cmd", { req }),

  cancelTranscription: () => invoke<void>("cancel_transcription_cmd"),

  generateYoutubeSeo: (req: {
    model: string;
    transcript_text: string;
    game_name: string;
    episode_number: number;
    title_pattern: string;
    game_summary: string;
    series_hashtags?: string;
    extra_instructions?: string | null;
  }) => invoke<YoutubeSeoResult>("generate_youtube_seo_cmd", { req }),

  generateThumbnail: (req: {
    model: string;
    output_path?: string | null;
    game_name: string;
    episode_number: number;
    thumb_text: string;
    expression: string;
    face_ref_paths: string[];
    game_frame_path?: string | null;
    extra_style?: string | null;
  }) => invoke<ThumbnailResult>("generate_thumbnail_cmd", { req }),

  testGemini: (apiKey: string, model: string) =>
    invoke<{ ok: boolean; model: string; reply: string }>("test_gemini_cmd", {
      apiKey,
      model,
    }),

  generateSeriesInfo: (gameName: string) =>
    invoke<{
      game_summary: string;
      hashtags: string;
      youtube_tags: string;
      context_prompt: string;
      cover_url?: string;
      cover_path?: string;
    }>("generate_series_info_cmd", { gameName }),

  runAudioMaster: (req: {
    media_path: string;
    game_track: number;
    mic_track: number;
    preset?: AudioPreset;
  }) => invoke<AudioMasterResult>("run_audio_master_cmd", { req }),

  cancelAudioMaster: () => invoke<void>("cancel_audio_master_cmd"),

  prepareMasterPreview: (
    mediaPath: string,
    gameTrack: number,
    micTrack: number,
    startSec: number,
    preset?: AudioPreset
  ) =>
    invoke<AudioPreviewPair>("prepare_master_preview_cmd", {
      mediaPath,
      gameTrack,
      micTrack,
      startSec,
      preset,
    }),

  onAudioMasterEvent: (
    cb: (ev: { progress: number; message: string }) => void
  ): Promise<UnlistenFn> =>
    listen("audio-master-event", (e) => cb(e.payload as never)),

  onTranscribeEvent: (
    cb: (event: {
      type: string;
      message?: string;
      segment?: TranscriptSegment;
      ratio?: number;
      current?: number;
      duration?: number;
      data?: {
        segments: TranscriptSegment[];
        language: string;
        duration: number;
        device_used: string;
      };
    }) => void
  ): Promise<UnlistenFn> => listen("transcribe-event", (e) => cb(e.payload as never)),

  getYoutubeStatus: () => invoke<GoogleAccountStatus>("get_youtube_status_cmd"),
  importYoutubeClientSecret: (sourcePath: string) =>
    invoke<GoogleAccountStatus>("import_youtube_client_secret_cmd", { sourcePath }),
  removeYoutubeClientSecret: () =>
    invoke<GoogleAccountStatus>("remove_youtube_client_secret_cmd"),
  connectYoutube: () => invoke<GoogleAccountStatus>("connect_youtube_cmd"),
  disconnectYoutube: () => invoke<GoogleAccountStatus>("disconnect_youtube_cmd"),
  connectGoogleDrive: () => invoke<GoogleAccountStatus>("connect_google_drive_cmd"),
  disconnectGoogleDrive: () => invoke<GoogleAccountStatus>("disconnect_google_drive_cmd"),
  syncGoogleDrive: (mode: "auto" | "push" | "pull" = "auto") =>
    invoke<DriveSyncResponse>("sync_google_drive_cmd", { mode }),
  getDriveSyncState: () =>
    invoke<LocalDriveSyncState | null>("get_drive_sync_state_cmd"),
  listYoutubePlaylists: () => invoke<YoutubePlaylist[]>("list_youtube_playlists_cmd"),
  createYoutubePlaylist: (req: {
    title: string;
    description?: string;
    privacy_status?: "public" | "unlisted" | "private";
  }) => invoke<YoutubePlaylist>("create_youtube_playlist_cmd", { req }),
  estimateYoutubeEpisode: (req: {
    game_name: string;
    playlist_id?: string | null;
    title_pattern?: string;
  }) => invoke<YoutubeEpisodeEstimate>("estimate_youtube_episode_cmd", { req }),
  startYoutubeUpload: (req: {
    video_path: string;
    title: string;
    description: string;
    tags: string;
    category_id: string;
    language: string;
    made_for_kids: boolean;
    thumbnail_path: string | null;
    playlist_id: string | null;
    playlist_title: string | null;
  }) => invoke<void>("start_youtube_upload_cmd", { req }),
  cancelYoutubeUpload: () => invoke<void>("cancel_youtube_upload_cmd"),
  onYoutubeUploadEvent: (
    cb: (event: YoutubeUploadEvent) => void
  ): Promise<UnlistenFn> => listen("youtube-upload-event", (e) => cb(e.payload as never)),

  toAssetUrl: (filePath: string) => convertFileSrc(filePath),

  pickVideoFile: async (): Promise<string | null> => {
    const res = await open({
      multiple: false,
      filters: [
        { name: "Vídeos MKV", extensions: ["mkv"] },
        {
          name: "Vídeos e Áudios",
          extensions: ["mkv", "mp4", "mov", "webm", "avi", "wav", "mp3", "m4a"],
        },
      ],
    });
    return typeof res === "string" ? res : null;
  },

  pickTextFile: async (): Promise<string | null> => {
    const res = await open({
      multiple: false,
      filters: [{ name: "Texto (.txt)", extensions: ["txt"] }],
    });
    return typeof res === "string" ? res : null;
  },

  pickJsonFile: async (): Promise<string | null> => {
    const res = await open({
      multiple: false,
      filters: [{ name: "JSON (Google Cloud)", extensions: ["json"] }],
    });
    return typeof res === "string" ? res : null;
  },

  pickSaveTxt: async (defaultPath: string): Promise<string | null> => {
    const res = await save({
      defaultPath,
      filters: [{ name: "Arquivo de Texto", extensions: ["txt"] }],
    });
    return res ?? null;
  },

  pickImageFiles: async (multiple = false): Promise<string[]> => {
    const res = await open({
      multiple,
      filters: [
        { name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp"] },
      ],
    });
    if (!res) return [];
    return Array.isArray(res) ? res : [res];
  },

  pickSaveImage: async (defaultPath: string): Promise<string | null> => {
    const res = await save({
      defaultPath,
      filters: [
        { name: "Imagem JPEG (YouTube)", extensions: ["jpg", "jpeg"] },
        { name: "Imagem PNG", extensions: ["png"] },
      ],
    });
    return res ?? null;
  },

  pickSaveVideo: async (defaultPath: string): Promise<string | null> => {
    const res = await save({
      defaultPath,
      filters: [
        { name: "Vídeo MP4 (Pronto para YouTube)", extensions: ["mp4"] },
        { name: "Vídeo MKV", extensions: ["mkv"] },
      ],
    });
    return res ?? null;
  },
};

export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":");
}

export function formatPreciseTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const whole = Math.floor(clamped);
  const tenths = Math.floor((clamped - whole) * 10);
  return `${formatTimestamp(whole)}.${tenths}s`;
}

export function formatTimestampInput(seconds: number): string {
  const clamped = Math.max(0, Math.round(seconds * 10) / 10);
  const whole = Math.floor(clamped);
  const tenths = Math.round((clamped - whole) * 10);
  if (tenths >= 10) {
    return formatTimestamp(whole + 1);
  }
  return tenths === 0
    ? formatTimestamp(whole)
    : `${formatTimestamp(whole)}.${tenths}`;
}

export function parseTimestampInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/s$/i, "").replace(/,/g, ".");
  if (!cleaned || cleaned.startsWith("-")) return null;

  const parts = cleaned.split(":");
  if (parts.length > 3) return null;

  const decRe = /^\d+(?:\.\d+)?$/;
  const intRe = /^\d+$/;

  if (parts.length === 1) {
    if (!decRe.test(parts[0])) return null;
    const sec = Number(parts[0]);
    return Number.isFinite(sec) && sec >= 0 ? sec : null;
  }

  if (parts.length === 2) {
    if (!intRe.test(parts[0]) || !decRe.test(parts[1])) return null;
    const min = Number(parts[0]);
    const sec = Number(parts[1]);
    if (!Number.isFinite(min) || !Number.isFinite(sec) || sec >= 60) return null;
    return min * 60 + sec;
  }

  if (!intRe.test(parts[0]) || !intRe.test(parts[1]) || !decRe.test(parts[2])) {
    return null;
  }
  const hrs = Number(parts[0]);
  const min = Number(parts[1]);
  const sec = Number(parts[2]);
  if (
    !Number.isFinite(hrs) ||
    !Number.isFinite(min) ||
    !Number.isFinite(sec) ||
    min >= 60 ||
    sec >= 60
  ) {
    return null;
  }
  return hrs * 3600 + min * 60 + sec;
}

export function formatTranscriptText(
  segments: TranscriptSegment[],
  includeTimestamps: boolean
): string {
  return segments
    .map((seg) =>
      includeTimestamps
        ? `[${formatTimestamp(seg.start)}] ${seg.text.trim()}`
        : seg.text.trim()
    )
    .join("\n");
}

export function defaultEpisodeDir(mediaPath: string): string {
  const idx = Math.max(mediaPath.lastIndexOf("\\"), mediaPath.lastIndexOf("/"));
  const parent = idx >= 0 ? mediaPath.slice(0, idx) : ".";
  return `${parent}\\.creator`;
}

export function defaultTranscriptPath(mediaPath: string): string {
  return `${defaultEpisodeDir(mediaPath)}\\transcricao.txt`;
}

export function defaultSeoTextPath(mediaPath: string): string {
  return `${defaultEpisodeDir(mediaPath)}\\seo.txt`;
}

export function defaultYoutubeResultPath(mediaPath: string): string {
  return `${defaultEpisodeDir(mediaPath)}\\youtube.json`;
}

export function defaultThumbnailDir(mediaPath: string): string {
  return `${defaultEpisodeDir(mediaPath)}\\thumbnail`;
}

export function defaultThumbnailPath(mediaPath: string, index: number): string {
  return `${defaultThumbnailDir(mediaPath)}\\thumbnail_${index}.jpg`;
}

export function scannedFramesToExtracted(scanned: ScannedFrame[]): ExtractedFrame[] {
  return scanned.map((f) =>
    typeof f.timestamp_sec === "number"
      ? {
          id: `scanned-${f.path}`,
          path: f.path,
          label: `Frame (${formatPreciseTimestamp(f.timestamp_sec)})`,
          timestampSec: f.timestamp_sec,
        }
      : {
          id: `scanned-${f.path}`,
          path: f.path,
          label: f.name,
        }
  );
}

export function parseTranscriptText(content: string): TranscriptSegment[] {
  const lines = content.split(/\r?\n/);
  const result: TranscriptSegment[] = [];
  const regex = /^\[(\d{2}):(\d{2}):(\d{2})\]\s*(.*)$/;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(regex);
    if (m) {
      const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      const text = m[4].trim();
      if (text) result.push({ start: secs, end: secs, text });
    } else {
      result.push({ start: 0, end: 0, text: line });
    }
  }
  return result;
}

export interface ParsedSeoFile {
  seo: YoutubeSeoResult;
  series_id?: string;
  episode_number?: number;
}

function sanitizeInlineText(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

export function formatSeoText(
  seo: YoutubeSeoResult,
  meta?: {
    seriesId?: string;
    seriesName?: string;
    episodeNumber?: number | null;
  }
): string {
  const blocks: string[] = [];

  const metaLines: string[] = [];
  if (meta?.seriesName?.trim()) {
    metaLines.push(`Série: ${sanitizeInlineText(meta.seriesName)}`);
  }
  if (meta?.seriesId?.trim()) {
    metaLines.push(`Série ID: ${sanitizeInlineText(meta.seriesId)}`);
  }
  if (typeof meta?.episodeNumber === "number" && meta.episodeNumber >= 1) {
    metaLines.push(`Episódio: ${meta.episodeNumber}`);
  }
  if (seo.selected_title?.trim()) {
    metaLines.push(`Título escolhido: ${sanitizeInlineText(seo.selected_title)}`);
  }
  if (metaLines.length > 0) {
    blocks.push(["=== METADADOS ===", ...metaLines].join("\n"));
  }

  blocks.push(
    ["=== TÍTULOS ===", ...seo.titles.map((t, i) => `${i + 1}. ${t}`)].join("\n")
  );
  blocks.push(["=== DESCRIÇÃO ===", seo.description].join("\n"));

  if (seo.highlight_moments && seo.highlight_moments.length > 0) {
    const momentLines = seo.highlight_moments.map((m, i) => {
      const ts = m.timestamp_label?.trim() || formatTimestamp(m.timestamp_seconds || 0);
      const expr = sanitizeInlineText(m.recommended_expression || "");
      const reason = sanitizeInlineText(m.reason || "");
      const thumbText = sanitizeInlineText(m.thumb_text || "");
      const base = `${i + 1}. [${ts}] (${expr}) — ${reason}`;
      return thumbText ? `${base} | Texto: ${thumbText}` : base;
    });
    blocks.push(["=== MOMENTOS ===", ...momentLines].join("\n"));
  }

  return blocks.join("\n\n");
}

function normalizeSectionHeader(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function parseSeoText(content: string): ParsedSeoFile | null {
  const sections: Record<string, string[]> = {};
  let current: string | null = null;
  const headerRe = /^===\s*(.+?)\s*===$/;

  for (const rawLine of content.split(/\r?\n/)) {
    const headerMatch = rawLine.trim().match(headerRe);
    if (headerMatch) {
      current = normalizeSectionHeader(headerMatch[1]);
      sections[current] = [];
      continue;
    }
    if (current) {
      sections[current].push(rawLine);
    }
  }

  let series_id: string | undefined;
  let episode_number: number | undefined;
  let selected_title: string | undefined;
  for (const rawLine of sections.METADADOS ?? []) {
    const line = rawLine.trim();
    const idMatch = line.match(/^S[eé]rie ID:\s*(.+)$/i);
    if (idMatch && idMatch[1].trim()) {
      series_id = idMatch[1].trim();
      continue;
    }
    const epMatch = line.match(/^Epis[oó]dio:\s*(\d+)$/i);
    if (epMatch) {
      const n = Number(epMatch[1]);
      if (Number.isFinite(n) && n >= 1) episode_number = n;
      continue;
    }
    const titleMatch = line.match(/^T[ií]tulo escolhido:\s*(.+)$/i);
    if (titleMatch && titleMatch[1].trim()) {
      selected_title = titleMatch[1].trim();
    }
  }

  const titles = (sections.TITULOS ?? [])
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^\d+\.\s*/, "").trim())
    .filter(Boolean);

  const description = (sections.DESCRICAO ?? []).join("\n").trim();
  const hashtags = Array.from(new Set(description.match(/#[\wÀ-ÿ]+/g) ?? []));

  const momentRe =
    /^(?:\d+\.\s*)?\[(\d{2}):(\d{2}):(\d{2})\]\s*\(([^)]*)\)\s*[—–-]\s*(.+?)(?:\s*\|\s*Texto:\s*(.*))?$/;
  const highlight_moments: HighlightMoment[] = [];
  for (const rawLine of sections.MOMENTOS ?? []) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(momentRe);
    if (!m) continue;
    const h = Number(m[1]);
    const min = Number(m[2]);
    const sec = Number(m[3]);
    highlight_moments.push({
      timestamp_seconds: h * 3600 + min * 60 + sec,
      timestamp_label: `${m[1]}:${m[2]}:${m[3]}`,
      recommended_expression: m[4].trim(),
      reason: m[5].trim(),
      thumb_text: (m[6] ?? "").trim(),
    });
  }

  if (titles.length === 0 && !description && highlight_moments.length === 0) {
    return null;
  }

  return {
    seo: {
      titles,
      selected_title: selected_title ?? titles[0] ?? "",
      description,
      hashtags,
      highlight_moments,
    },
    series_id,
    episode_number,
  };
}
