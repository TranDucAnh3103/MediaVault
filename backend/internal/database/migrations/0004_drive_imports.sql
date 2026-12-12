CREATE TABLE IF NOT EXISTS drive_import_batches (
    id TEXT PRIMARY KEY,
    folder_url TEXT NOT NULL,
    folder_id TEXT NOT NULL,
    source_kind TEXT NOT NULL DEFAULT 'folder',
    collection_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    total_files INTEGER NOT NULL DEFAULT 0,
    completed_files INTEGER NOT NULL DEFAULT 0,
    failed_files INTEGER NOT NULL DEFAULT 0,
    current_file_name TEXT NOT NULL DEFAULT '',
    current_file_bytes INTEGER NOT NULL DEFAULT 0,
    current_file_total INTEGER NOT NULL DEFAULT 0,
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_drive_import_batches_created
    ON drive_import_batches (created_at DESC);

CREATE TABLE IF NOT EXISTS drive_import_items (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES drive_import_batches(id) ON DELETE CASCADE,
    drive_file_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT '',
    expected_size INTEGER NOT NULL DEFAULT 0,
    downloaded_bytes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    media_id TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drive_import_items_batch
    ON drive_import_items (batch_id, sort_order ASC);
