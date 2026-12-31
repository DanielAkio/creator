export interface AppSettings {
  gemini_api_key: string;
  gemini_text_model: string;
  gemini_image_model: string;
  default_game_track: number;
  default_mic_track: number;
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
  youtube_playlist_id?: string;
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
  updated_at_ms?: number;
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
  selected_title?: string;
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

export interface ScannedFrame {
  path: string;
  name: string;
  timestamp_sec?: number | null;
}

export interface ScannedThumbnail {
  path: string;
  index: number;
  width: number;
  height: number;
  size_bytes: number;
}

export interface EpisodeFilesScan {
  transcript_path?: string | null;
  seo_path?: string | null;
  youtube_path?: string | null;
  reference_frames: ScannedFrame[];
  thumbnails: ScannedThumbnail[];
}

export interface GoogleAccountStatus {
  has_client_secret: boolean;
  connected: boolean;
  drive_connected: boolean;
  drive_needs_reconnect?: boolean;
  drive_email?: string;
  drive_display_name?: string;
  drive_error?: string;
  is_brand_account?: boolean;
  token_expired?: boolean;
  offline?: boolean;
  channel_id?: string;
  channel_title?: string;
  channel_handle?: string;
  channel_thumbnail?: string;
  error?: string;
}

export type DriveSyncAction = "pushed" | "pulled" | "merged" | "up_to_date";

export interface DriveSyncResult {
  action: DriveSyncAction;
  uploaded_assets: number;
  downloaded_assets: number;
  removed_local_assets: number;
  removed_remote_assets: number;
  drive_email?: string;
  last_synced_at_ms: number;
  last_synced_updated_at_ms: number;
}

export interface DriveSyncResponse {
  sync: DriveSyncResult;
  app_data: AppData;
}

export interface LocalDriveSyncState {
  last_synced_at_ms?: number;
  last_synced_updated_at_ms?: number;
  drive_email?: string;
  config_md5?: string;
}

export interface DriveSyncUiState {
  status: "idle" | "syncing" | "synced" | "error" | "offline" | "needs_reconnect";
  lastSyncedAtMs?: number;
  lastMessage?: string;
  error?: string;
}

export interface YoutubePlaylist {
  id: string;
  title: string;
  item_count: number;
  thumbnail_url?: string;
}

export interface YoutubeEpisodeEstimate {
  next_episode: number;
  last_episode?: number | null;
  last_video_title?: string | null;
  source: "playlist" | "channel_uploads";
  matched_videos: number;
}

export interface YoutubeUploadResult {
  video_id: string;
  watch_url: string;
  studio_url: string;
  title: string;
  privacy_status: string;
  uploaded_at: string;
  thumbnail_uploaded: boolean;
  thumbnail_warning?: string | null;
  playlist_added: boolean;
  playlist_id?: string | null;
  playlist_title?: string | null;
  playlist_warning?: string | null;
}

export interface YoutubeUploadEvent {
  type: string;
  stage?: string;
  message?: string;
  ratio?: number;
  uploaded_bytes?: number;
  total_bytes?: number;
  speed_bps?: number;
  eta_seconds?: number | null;
  data?: YoutubeUploadResult;
}

export interface PreparedEpisode {
  mediaInfo: MediaInfo;
  segments: TranscriptSegment[];
  seoResult: YoutubeSeoResult | null;
  extractedFrames: ExtractedFrame[];
  thumbnails: ThumbnailResult[];
  audioResult: AudioMasterResult | null;
  youtubeResult: YoutubeUploadResult | null;
  seriesId: string;
  episodeNumber: number | null;
}

export type EpisodeStepId = "process" | "seo" | "thumbnail" | "youtube";
