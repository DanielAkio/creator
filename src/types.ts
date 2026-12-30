export const DEFAULT_TRANSCRIPTION_MODEL = "Qwen/Qwen3-ASR-1.7B-hf";

export const TRANSCRIPTION_MODELS = [
  {
    group: "Qwen3-ASR (GPU)",
    items: [
      { value: "Qwen/Qwen3-ASR-1.7B-hf", label: "Qwen3-ASR 1.7B (Máxima qualidade PT-BR)" },
      { value: "Qwen/Qwen3-ASR-0.6B-hf", label: "Qwen3-ASR 0.6B (Leve e rápido)" },
    ],
  },
  {
    group: "Whisper (faster-whisper)",
    items: [
      { value: "large-v3", label: "Whisper large-v3" },
      { value: "large-v3-turbo", label: "Whisper large-v3-turbo (Rápido)" },
      { value: "medium", label: "Whisper medium" },
      { value: "small", label: "Whisper small" },
    ],
  },
] as const;

export interface AppSettings {
  gemini_api_key: string;
  gemini_text_model: string;
  gemini_image_model: string;
  default_game_track: number;
  default_mic_track: number;
  transcription_model: string;
  transcription_language: string;
  prompt_seo_title: string;
  prompt_seo_description: string;
  prompt_seo_moments: string;
  prompt_thumbnail: string;
  prompt_series_info: string;
}

export interface SeriesProfile {
  id: string;
  game_name: string;
  title_pattern: string;
  game_summary: string;
  hashtags: string;
  youtube_tags: string;
  context_prompt: string;
  cover_path?: string;
}

export interface FaceExpression {
  id: string;
  label: string;
  path: string;
}

export interface AppData {
  settings: AppSettings;
  series: SeriesProfile[];
  face_refs: string[];
  face_expressions: FaceExpression[];
}

export interface AudioTrack {
  track_number: number;
  stream_index: number;
  codec: string;
  channels: number;
  sample_rate: number;
  language?: string | null;
  title?: string | null;
  label: string;
}

export interface MediaInfo {
  path: string;
  duration: number;
  tracks: AudioTrack[];
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface HighlightMoment {
  timestamp_seconds: number;
  timestamp_label: string;
  reason: string;
  thumb_text: string;
  recommended_expression: string;
}

export interface YoutubeSeoResult {
  titles: string[];
  episode_summary?: string;
  description: string;
  hashtags: string[];
  highlight_moments: HighlightMoment[];
}

export interface ThumbnailResult {
  path: string;
  width: number;
  height: number;
  size_bytes: number;
  model: string;
}

export interface AudioPreset {
  highpass_hz: number;
  noise_reduction_db: number;
  mud_cut_db: number;
  presence_db: number;
  treble_db: number;
  voice_lufs: number;
  game_lufs: number;
}

export interface AudioMasterResult {
  output_path: string;
  mic_measured_lufs: string;
  game_measured_lufs?: string | null;
}

export interface AudioPreviewPair {
  original_path: string;
  mastered_path: string;
}

export interface ExtractedFrame {
  id: string;
  path: string;
  label: string;
  timestampSec?: number;
  thumbText?: string;
  expression?: string;
}

export interface StripFrame {
  path: string;
  timestamp_sec: number;
}

export interface EpisodeProjectState {
  version: number;
  media_path: string;
  series_id?: string;
  episode_number?: number;
  segments: TranscriptSegment[];
  seo_result: YoutubeSeoResult | null;
  extracted_frames?: ExtractedFrame[];
  strip_frames?: StripFrame[];
  thumbnails: ThumbnailResult[];
  audio_result: AudioMasterResult | null;
}

export type TabId = "episode" | "settings";

export type EpisodeStepId = "transcribe" | "seo" | "thumbnail" | "audio";
