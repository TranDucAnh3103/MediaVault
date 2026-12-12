ALTER TABLE media ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN thumbnail_key TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN thumbnail_mime TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN thumbnail_width INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN thumbnail_height INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN thumbnail_size_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN thumbnail_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN metadata_error TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN thumbnail_error TEXT NOT NULL DEFAULT '';

ALTER TABLE jobs ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 3;
ALTER TABLE jobs ADD COLUMN payload TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN error_message TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS media_streams (
    id TEXT PRIMARY KEY,
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    stream_index INTEGER NOT NULL,
    stream_type TEXT NOT NULL,
    codec TEXT NOT NULL DEFAULT '',
    profile TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT '',
    channels INTEGER NOT NULL DEFAULT 0,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    bitrate INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    UNIQUE(media_id, stream_index)
);

CREATE TABLE IF NOT EXISTS collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_items (
    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL,
    PRIMARY KEY (collection_id, media_id)
);

CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_tags (
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (media_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_media_title
    ON media (title);

CREATE INDEX IF NOT EXISTS idx_media_deleted_created
    ON media (deleted_at, created_at, id);

CREATE INDEX IF NOT EXISTS idx_media_streams_media_id
    ON media_streams (media_id, stream_index);

CREATE INDEX IF NOT EXISTS idx_collection_items_media
    ON collection_items (media_id);

CREATE INDEX IF NOT EXISTS idx_media_tags_tag
    ON media_tags (tag_id);
