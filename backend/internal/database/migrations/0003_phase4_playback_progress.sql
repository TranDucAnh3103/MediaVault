CREATE TABLE IF NOT EXISTS playback_progress (
    media_id TEXT PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    position_ms INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_playback_progress_updated
    ON playback_progress (updated_at DESC);

CREATE TABLE IF NOT EXISTS watch_history (
    id TEXT PRIMARY KEY,
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    watched_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_watch_history_ended
    ON watch_history (ended_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_watch_history_media
    ON watch_history (media_id, ended_at DESC);
