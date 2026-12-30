import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppData,
  AppSettings,
  AudioMasterResult,
  AudioPreset,
  AudioPreviewPair,
  MediaInfo,
  SeriesProfile,
  ThumbnailResult,
  TranscriptSegment,
  YoutubeSeoResult,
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
  extractVideoFrame: (mediaPath: string, timestampSec: number) =>
    invoke<string>("extract_video_frame_cmd", { mediaPath, timestampSec }),
  extractVideoClip: (
    mediaPath: string,
    centerSec: number,
    halfWindowSec = 5.0
  ) =>
    invoke<{ path: string; start_sec: number; duration_sec: number }>(
      "extract_video_clip_cmd",
      { mediaPath, centerSec, halfWindowSec }
    ),
  extractFrameStrip: (
    mediaPath: string,
    centerSec: number,
    halfWindowSec = 5.0,
    fps = 1.0
  ) =>
    invoke<{ path: string; timestamp_sec: number }[]>(
      "extract_frame_strip_cmd",
      { mediaPath, centerSec, halfWindowSec, fps }
    ),
  copyFile: (source: string, destination: string) =>
    invoke<string>("copy_file_cmd", { source, destination }),
  saveFrameBytes: (mediaPath: string, timestampSec: number, bytes: number[]) =>
    invoke<string>("save_frame_bytes_cmd", { mediaPath, timestampSec, bytes }),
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
    model: string;
    language: string;
    device: string;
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

export function mediaFileStem(mediaPath: string): string {
  const idx = Math.max(mediaPath.lastIndexOf("\\"), mediaPath.lastIndexOf("/"));
  const name = idx >= 0 ? mediaPath.slice(idx + 1) : mediaPath;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return stem || "video";
}

export function defaultEpisodeDir(mediaPath: string): string {
  const idx = Math.max(mediaPath.lastIndexOf("\\"), mediaPath.lastIndexOf("/"));
  const parent = idx >= 0 ? mediaPath.slice(0, idx) : ".";
  return `${parent}\\.creator`;
}

export function defaultTranscriptPath(mediaPath: string): string {
  return `${defaultEpisodeDir(mediaPath)}\\${mediaFileStem(mediaPath)}_transcricao.txt`;
}

export function defaultSeoTextPath(mediaPath: string): string {
  return `${defaultEpisodeDir(mediaPath)}\\${mediaFileStem(mediaPath)}_seo.txt`;
}

export function defaultEpisodeStatePath(mediaPath: string): string {
  return `${defaultEpisodeDir(mediaPath)}\\${mediaFileStem(mediaPath)}_state.json`;
}

export function defaultThumbnailPath(mediaPath: string, index: number): string {
  return `${defaultEpisodeDir(mediaPath)}\\${mediaFileStem(mediaPath)}_thumbnail_${index}.jpg`;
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
