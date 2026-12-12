CREATE TABLE IF NOT EXISTS comics (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source_folder TEXT NOT NULL DEFAULT '',
    storage_dir TEXT NOT NULL UNIQUE,
    page_count INTEGER NOT NULL DEFAULT 0,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    cover_page_index INTEGER NOT NULL DEFAULT 1,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    last_read_page INTEGER NOT NULL DEFAULT 0,
    last_read_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_comics_created
    ON comics (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_comics_title
    ON comics (title COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_comics_favorite
    ON comics (is_favorite, created_at DESC);

CREATE TABLE IF NOT EXISTS comic_pages (
    id TEXT PRIMARY KEY,
    comic_id TEXT NOT NULL REFERENCES comics(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    original_filename TEXT NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(comic_id, page_number)
);

CREATE INDEX IF NOT EXISTS idx_comic_pages_order
    ON comic_pages (comic_id, page_number ASC);
