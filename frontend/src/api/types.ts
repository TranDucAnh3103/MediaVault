export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    request_id: string;
  };
}

export interface StreamInfo {
  Index: number;
  Type: string;
  Codec: string;
  Profile: string;
  Language: string;
  Channels: number;
  Width: number;
  Height: number;
  Bitrate: number;
  IsDefault: boolean;
}

export interface Tag {
  id: string;
  name: string;
  created_at: string;
}

export interface Collection {
  id: string;
  name: string;
  description: string;
  pinned: boolean;
  item_count?: number;
  created_at: string;
  updated_at: string;
}

export interface MediaItem {
  id: string;
  title: string;
  description: string;
  original_filename: string;
  container: string;
  mime_type: string;
  size_bytes: number;
  sha256?: string;
  duration_ms: number;
  width: number;
  height: number;
  video_codec: string;
  video_profile?: string;
  video_bitrate: number;
  audio_codec: string;
  audio_channels: number;
  audio_bitrate: number;
  metadata_status: string;
  thumbnail_status: string;
  media_status: string;
  is_favorite: boolean;
  thumbnail_mime?: string;
  thumbnail_width?: number;
  thumbnail_height?: number;
  thumbnail_size_bytes?: number;
  thumbnail_version: number;
  poster_url?: string;
  metadata_error?: string;
  thumbnail_error?: string;
  created_at: string;
  updated_at: string;
  streams?: StreamInfo[];
  tags?: Tag[];
  collections?: Collection[];
}

export interface ListMediaResponse {
  items: MediaItem[];
  next_cursor?: string;
  has_more: boolean;
  total_items?: number;
  page?: number;
  limit?: number;
  total_pages?: number;
}

export interface MediaPosition {
  media_id: string;
  found: boolean;
  index: number;
  page: number;
  default_page: number;
  limit: number;
  total_items: number;
  total_pages: number;
}

export interface VariantInfo {
  key: string;
  label: string;
  container: string;
  video_codec: string;
  audio_codec?: string;
  width: number;
  height: number;
  bitrate: number;
  size_bytes: number;
  mime_type: string;
  codec_hint?: string;
  stream_url: string;
}

export interface CompatibilityInfo {
  status: 'direct_play' | 'remux_recommended' | 'unsupported_codec';
  direct_play: boolean;
  can_remux: boolean;
  reason: string;
  guidance?: string;
}

export interface ProgressSummary {
  position_ms: number;
  duration_ms: number;
  completed: boolean;
  should_resume: boolean;
  completed_at?: string;
  updated_at?: string;
}

export interface PlaybackDescriptor {
  media_id: string;
  title: string;
  duration_ms: number;
  streams: {
    container: string;
    video_codec: string;
    video_profile?: string;
    audio_codec: string;
    audio_channels?: number;
    width: number;
    height: number;
    bitrate: number;
  };
  available_variants: VariantInfo[];
  compatibility: CompatibilityInfo;
  progress: ProgressSummary;
}

export interface ProgressRecord {
  media_id: string;
  position_ms: number;
  duration_ms: number;
  completed: boolean;
  should_resume: boolean;
  completed_at?: string;
  updated_at: string;
}

export interface ContinueWatchingItem {
  media_id: string;
  title: string;
  poster_url?: string;
  thumbnail_status: string;
  width: number;
  height: number;
  position_ms: number;
  duration_ms: number;
  updated_at: string;
}

export interface HistoryItem {
  id: string;
  media_id: string;
  title: string;
  poster_url?: string;
  thumbnail_status: string;
  duration_ms: number;
  watched_ms: number;
  started_at: string;
  ended_at: string;
}

export interface HistoryPage {
  items: HistoryItem[];
  next_cursor?: string;
  has_more: boolean;
  page?: number;
  limit?: number;
  total_items?: number;
  total_pages?: number;
}

export interface UploadSession {
  id: string;
  original_filename: string;
  title: string;
  expected_size: number;
  offset: number;
  chunk_size: number;
  status: string;
  media_id?: string;
  expires_at: string;
}

export interface UploadCompleteResult {
  media_id: string;
  title: string;
  original_filename: string;
  size_bytes: number;
  sha256: string;
  mime_type: string;
  container: string;
  media_status: string;
  metadata_status: string;
  thumbnail_status: string;
}

export interface JobStats {
  queued: number;
  deferred: number;
  running: number;
  failed: number;
  max_pending: number;
  paused: boolean;
}

export interface JobItem {
  id: string;
  job_type: string;
  media_id?: string;
  status: string;
  priority: number;
  attempts: number;
  max_attempts: number;
  last_error_code?: string;
  error_message?: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
}

export interface AdminJobsResponse {
  stats: JobStats;
  items: JobItem[];
  page?: number;
  limit?: number;
  total_items?: number;
  total_pages?: number;
}

export interface AdminStorageResponse {
  total_bytes: number;
  available_bytes: number;
  reserve_bytes: number;
  low_space: boolean;
  same_filesystem: boolean;
  quota_bytes: number;
  vault_used_bytes: number;
  vault_available_bytes: number;
  vault_breakdown: {
    library_bytes: number;
    comics_bytes?: number;
    staging_bytes: number;
    thumbnails_bytes: number;
    total_bytes: number;
  };
  quota_exceeded: boolean;
  max_safe_quota_bytes: number;
  media: {
    total_media: number;
    ready_media: number;
    missing_media: number;
    ready_posters: number;
    total_media_bytes: number;
    total_thumbnail_bytes: number;
  };
  comics?: {
    total_comics: number;
    total_pages: number;
    total_comic_bytes: number;
  };
}

export interface DriveImportItem {
  id: string;
  batch_id: string;
  drive_file_id: string;
  file_name: string;
  mime_type?: string;
  expected_size: number;
  downloaded_bytes: number;
  status: 'pending' | 'downloading' | 'finalizing' | 'completed' | 'failed' | 'cancelled' | string;
  media_id?: string;
  error_message?: string;
  sort_order: number;
  updated_at: string;
}

export interface DriveImportBatch {
  id: string;
  folder_url: string;
  folder_id: string;
  source_kind: 'folder' | 'file' | string;
  collection_id?: string;
  status: 'queued' | 'listing' | 'running' | 'completed' | 'completed_with_errors' | 'cancelled' | 'failed' | string;
  total_files: number;
  completed_files: number;
  failed_files: number;
  current_file_name?: string;
  current_file_bytes: number;
  current_file_total: number;
  error_message?: string;
  created_at: string;
  updated_at: string;
  finished_at?: string;
  items?: DriveImportItem[];
}

export interface ComicPage {
  id: string;
  comic_id: string;
  page_number: number;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  width: number;
  height: number;
  url: string;
  created_at: string;
}

export interface ComicItem {
  id: string;
  title: string;
  description: string;
  source_folder: string;
  storage_dir: string;
  page_count: number;
  size_bytes: number;
  cover_page_index: number;
  cover_url?: string;
  is_favorite: boolean;
  last_read_page: number;
  last_read_at?: string;
  created_at: string;
  updated_at: string;
  pages?: ComicPage[];
}

export interface ListComicsResponse {
  items: ComicItem[];
  has_more: boolean;
  total_items: number;
  page: number;
  limit: number;
  total_pages: number;
}

export interface ComicPagesWindow {
  pages: ComicPage[];
  total_pages: number;
  offset: number;
  limit: number;
  has_more: boolean;
}
