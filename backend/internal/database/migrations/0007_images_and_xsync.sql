CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    original_filename TEXT NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    thumb_key TEXT NOT NULL DEFAULT '',
    mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    source_type TEXT NOT NULL DEFAULT 'upload',
    source_ref TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_images_created
    ON images (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_images_title
    ON images (title COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_images_favorite
    ON images (is_favorite, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_images_sha256
    ON images (sha256);

ALTER TABLE drive_import_items ADD COLUMN item_kind TEXT NOT NULL DEFAULT 'video';
ALTER TABLE drive_import_items ADD COLUMN target_comic_id TEXT NOT NULL DEFAULT '';
ALTER TABLE drive_import_items ADD COLUMN target_image_id TEXT NOT NULL DEFAULT '';
ALTER TABLE drive_import_items ADD COLUMN group_name TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS x_connections (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    account_handle TEXT NOT NULL DEFAULT '',
    account_name TEXT NOT NULL DEFAULT '',
    x_user_id TEXT NOT NULL DEFAULT '',
    client_id TEXT NOT NULL DEFAULT '',
    client_secret TEXT NOT NULL DEFAULT '',
    redirect_uri TEXT NOT NULL DEFAULT '',
    access_token TEXT NOT NULL DEFAULT '',
    refresh_token TEXT NOT NULL DEFAULT '',
    token_expires_at TEXT NOT NULL DEFAULT '',
    auto_sync_enabled INTEGER NOT NULL DEFAULT 0,
    sync_bookmarks INTEGER NOT NULL DEFAULT 1,
    sync_likes INTEGER NOT NULL DEFAULT 1,
    sync_interval_minutes INTEGER NOT NULL DEFAULT 60,
    group_multi_photos_as_comic INTEGER NOT NULL DEFAULT 0,
    last_synced_at TEXT,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS x_sync_jobs (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    total_items INTEGER NOT NULL DEFAULT 0,
    imported_items INTEGER NOT NULL DEFAULT 0,
    skipped_items INTEGER NOT NULL DEFAULT 0,
    failed_items INTEGER NOT NULL DEFAULT 0,
    current_item TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_x_sync_jobs_created
    ON x_sync_jobs (created_at DESC);

CREATE TABLE IF NOT EXISTS x_imported_items (
    id TEXT PRIMARY KEY,
    tweet_id TEXT NOT NULL,
    media_key TEXT NOT NULL,
    source TEXT NOT NULL,
    author_handle TEXT NOT NULL DEFAULT '',
    tweet_text TEXT NOT NULL DEFAULT '',
    media_type TEXT NOT NULL,
    target_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE(tweet_id, media_key)
);

CREATE INDEX IF NOT EXISTS idx_x_imported_items_created
    ON x_imported_items (created_at DESC);
