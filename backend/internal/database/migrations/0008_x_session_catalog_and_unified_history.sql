ALTER TABLE x_connections ADD COLUMN auth_token TEXT NOT NULL DEFAULT '';
ALTER TABLE x_connections ADD COLUMN ct0 TEXT NOT NULL DEFAULT '';
ALTER TABLE x_connections ADD COLUMN session_valid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE x_connections ADD COLUMN session_checked_at TEXT;
ALTER TABLE x_connections ADD COLUMN bookmarks_query_id TEXT NOT NULL DEFAULT '';
ALTER TABLE x_connections ADD COLUMN likes_query_id TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS x_scanned_tweets (
    source TEXT NOT NULL,
    tweet_id TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    PRIMARY KEY (source, tweet_id)
);

CREATE INDEX IF NOT EXISTS idx_x_scanned_tweets_source_time
    ON x_scanned_tweets (source, first_seen_at DESC);

CREATE TABLE IF NOT EXISTS x_catalog_items (
    id TEXT PRIMARY KEY,
    tweet_id TEXT NOT NULL,
    media_key TEXT NOT NULL,
    source TEXT NOT NULL,
    author_handle TEXT NOT NULL DEFAULT '',
    author_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    tweet_text TEXT NOT NULL DEFAULT '',
    tweet_url TEXT NOT NULL DEFAULT '',
    media_type TEXT NOT NULL,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    thumbnail_url TEXT NOT NULL DEFAULT '',
    media_url TEXT NOT NULL DEFAULT '',
    hls_url TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'listed',
    local_target_type TEXT NOT NULL DEFAULT '',
    local_target_id TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    tweet_created_at TEXT NOT NULL DEFAULT '',
    scanned_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(tweet_id, media_key)
);

CREATE INDEX IF NOT EXISTS idx_x_catalog_type_scanned
    ON x_catalog_items (media_type, scanned_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_x_catalog_source_scanned
    ON x_catalog_items (source, scanned_at DESC);

CREATE INDEX IF NOT EXISTS idx_x_catalog_status_scanned
    ON x_catalog_items (status, scanned_at DESC);

ALTER TABLE media ADD COLUMN source_type TEXT NOT NULL DEFAULT 'local';
ALTER TABLE media ADD COLUMN external_stream_url TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN external_poster_url TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS view_history (
    id TEXT PRIMARY KEY,
    item_type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    poster_url TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    watched_ms INTEGER NOT NULL DEFAULT 0,
    last_page INTEGER NOT NULL DEFAULT 0,
    total_pages INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_view_history_ended
    ON view_history (ended_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_view_history_type_ended
    ON view_history (item_type, ended_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_view_history_item
    ON view_history (item_type, item_id, ended_at DESC);

INSERT OR IGNORE INTO view_history (
    id, item_type, item_id, title, poster_url, duration_ms, watched_ms,
    last_page, total_pages, started_at, ended_at
)
SELECT
    h.id,
    CASE WHEN m.height > m.width AND m.width > 0 THEN 'short' ELSE 'video' END,
    h.media_id,
    m.title,
    CASE
        WHEN m.thumbnail_status = 'ready' AND m.thumbnail_version > 0
            THEN '/api/v1/media/' || m.id || '/poster?v=' || m.thumbnail_version
        ELSE ''
    END,
    m.duration_ms,
    h.watched_ms,
    0,
    0,
    h.started_at,
    h.ended_at
FROM watch_history h
JOIN media m ON m.id = h.media_id
WHERE m.deleted_at IS NULL;
