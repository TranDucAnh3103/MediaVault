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
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
  created_at: string;
}

export interface Collection {
  id: string;
  name: string;
  description: string;
  pinned: boolean;
  item_count?: number;
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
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
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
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
  direct_url?: string;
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
  item_type?: 'video' | 'short' | 'comic' | 'image';
  item_id?: string;
  media_id: string;
  title: string;
  poster_url?: string;
  thumbnail_status: string;
  duration_ms: number;
  watched_ms: number;
  last_page?: number;
  total_pages?: number;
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
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
}

export interface XJobStats {
  queued: number;
  running: number;
  failed: number;
  total: number;
}

export interface AdminJobsResponse {
  stats: JobStats;
  items: JobItem[];
  page?: number;
  limit?: number;
  total_items?: number;
  total_pages?: number;
  x_jobs?: XSyncJob[];
  x_stats?: XJobStats;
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
    images_bytes?: number;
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
  images?: {
    total_images: number;
    total_image_bytes: number;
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
  item_kind?: 'video' | 'comic_page' | 'image' | string;
  target_comic_id?: string;
  target_image_id?: string;
  group_name?: string;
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
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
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
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
  created_at: string;
}

export interface ComicPageSlot {
  page_number: number;
  width: number;
  height: number;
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
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
  created_at: string;
  updated_at: string;
  pages?: ComicPage[];
  page_slots?: ComicPageSlot[];
}

export interface ComicPosition {
  comic_id: string;
  found: boolean;
  index: number;
  page: number;
  default_page: number;
  limit: number;
  total_items: number;
  total_pages: number;
}

export interface ImageItem {
  id: string;
  title: string;
  description: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256?: string;
  width: number;
  height: number;
  is_favorite: boolean;
  source_type: string;
  source_ref?: string;
  file_url: string;
  thumb_url: string;
  created_at: string;
  updated_at: string;
}

export interface ImageListResponse {
  items: ImageItem[];
  has_more: boolean;
  total_items: number;
  page: number;
  limit: number;
  total_pages: number;
}

export interface ImagePosition {
  image_id: string;
  found: boolean;
  index: number;
  page: number;
  default_page: number;
  limit: number;
  total_items: number;
  total_pages: number;
}

export interface UnifiedSearchBucket<T> {
  items: T[];
  total: number;
}

export interface UnifiedSearchResponse {
  query: string;
  type: 'all' | 'video' | 'short' | 'comic' | 'image';
  total: number;
  videos: UnifiedSearchBucket<MediaItem>;
  shorts: UnifiedSearchBucket<MediaItem>;
  comics: UnifiedSearchBucket<ComicItem>;
  images: UnifiedSearchBucket<ImageItem>;
}

export interface ChoiceOption<T = number | string> {
  value: T;
  label: string;
}

export interface ThumbnailSpecOption {
  key: string;
  label: string;
  max_width: number;
  max_height: number;
  quality: number;
}

export interface RuntimeSettings {
  stream_chunk_mb: number;
  x2_boost_multiplier: number;
  default_playback_rate: number;
  autoplay_next_default: boolean;
  completion_threshold_pct: number;
  thumbnail_preset: string;
  library_page_size: number;
  comics_page_size: number;
  images_page_size: number;
  comic_window_size: number;
  comic_default_mode: 'strip' | 'single';
  upload_chunk_mb: number;
  comic_upload_batch_files: number;
  comic_upload_batch_mb: number;
  job_timeout_seconds: number;
}

export interface ClientSettings {
  stream_chunk_mb: number;
  x2_boost_multiplier: number;
  default_playback_rate: number;
  autoplay_next_default: boolean;
  thumbnail_preset: string;
  library_page_size: number;
  comics_page_size: number;
  images_page_size: number;
  comic_window_size: number;
  comic_default_mode: 'strip' | 'single';
  upload_chunk_mb: number;
  comic_upload_batch_files: number;
  comic_upload_batch_mb: number;
}

export interface SettingsOptions {
  stream_chunk_mb: ChoiceOption<number>[];
  x2_boost_multiplier: ChoiceOption<number>[];
  default_playback_rate: ChoiceOption<number>[];
  completion_threshold_pct: ChoiceOption<number>[];
  thumbnail_preset: ThumbnailSpecOption[];
  library_page_size: ChoiceOption<number>[];
  comics_page_size: ChoiceOption<number>[];
  images_page_size: ChoiceOption<number>[];
  comic_window_size: ChoiceOption<number>[];
  comic_default_mode: ChoiceOption<'strip' | 'single'>[];
  upload_chunk_mb: ChoiceOption<number>[];
  comic_upload_batch_files: ChoiceOption<number>[];
  comic_upload_batch_mb: ChoiceOption<number>[];
  job_timeout_seconds: ChoiceOption<number>[];
}

export interface AdminSettingsResponse {
  settings: RuntimeSettings;
  options: SettingsOptions;
}

export interface XConnectionStatus {
  connected: boolean;
  configured: boolean;
  has_client_secret: boolean;
  has_session_cookie?: boolean;
  session_valid?: boolean;
  session_checked_at?: string;
  account_handle?: string;
  account_name?: string;
  x_user_id?: string;
  client_id?: string;
  redirect_uri?: string;
  auto_sync_enabled: boolean;
  sync_bookmarks: boolean;
  sync_likes: boolean;
  sync_interval_minutes: number;
  group_multi_photos_as_comic: boolean;
  last_synced_at?: string;
  last_error?: string;
  catalog_videos?: number;
  catalog_photos?: number;
  catalog_long_videos?: number;
  catalog_total?: number;
}

export interface XSyncJob {
  id: string;
  source: string;
  status: 'queued' | 'running' | 'completed' | 'completed_with_errors' | 'cancelled' | 'failed' | string;
  total_items: number;
  imported_items: number;
  skipped_items: number;
  failed_items: number;
  current_item?: string;
  error_message?: string;
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
  created_at: string;
  updated_at: string;
  finished_at?: string;
}

export interface XImportedItem {
  id: string;
  tweet_id: string;
  media_key: string;
  source: string;
  author_handle?: string;
  tweet_text?: string;
  media_type: string;
  target_id?: string;
  status: string;
  error_message?: string;
  file_mtime_ns?: number;
  source_type?: string;
  external_stream_url?: string;
  created_at: string;
}

export interface XStatusResponse {
  connection: XConnectionStatus;
  jobs: XSyncJob[];
  imported_items: XImportedItem[];
}

export interface XConfigInput {
  client_id?: string;
  client_secret?: string;
  redirect_uri?: string;
  auto_sync_enabled?: boolean;
  sync_bookmarks?: boolean;
  sync_likes?: boolean;
  sync_interval_minutes?: number;
  group_multi_photos_as_comic?: boolean;
}

export interface XImportRequest {
  urls?: string[];
  raw_json?: string;
  source?: string;
}

export interface XSessionImportRequest {
  raw?: string;
  auth_token?: string;
  ct0?: string;
}

export interface XScanRequest {
  source?: 'both' | 'bookmarks' | 'likes';
  full_rescan?: boolean;
  stop_after_duplicates?: number;
}

export interface XCatalogItem {
  id: string;
  tweet_id: string;
  media_key: string;
  source: string;
  author_handle?: string;
  author_name?: string;
  title: string;
  tweet_text?: string;
  tweet_url?: string;
  media_type: 'video' | 'animated_gif' | 'photo' | string;
  duration_ms: number;
  width: number;
  height: number;
  thumbnail_url?: string;
  media_url?: string;
  hls_url?: string;
  status: 'listed' | 'downloaded' | 'linked' | 'failed' | string;
  local_target_type?: string;
  local_target_id?: string;
  error_message?: string;
  is_long_video: boolean;
  tweet_created_at?: string;
  scanned_at: string;
}

export interface XCatalogCounts {
  total: number;
  videos: number;
  photos: number;
  long_videos: number;
  downloaded: number;
  linked: number;
}

export interface XCatalogListResponse {
  items: XCatalogItem[];
  counts: XCatalogCounts;
  page: number;
  limit: number;
  total_items: number;
  total_pages: number;
  has_more: boolean;
}

export interface XCatalogDownloadRequest {
  ids?: string[];
  media_type?: 'all' | 'video' | 'photo';
  all_listed?: boolean;
}

export interface XCatalogBulkLinkResult {
  linked: number;
  skipped: number;
  failed: number;
  media_ids: string[];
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
