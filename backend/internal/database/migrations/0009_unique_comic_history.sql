-- Preserve older records while exposing only the latest visit for each comic.
ALTER TABLE view_history ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0;

UPDATE view_history SET superseded = 1
WHERE id IN (
    SELECT id FROM (
        SELECT id, ROW_NUMBER() OVER (
            PARTITION BY item_id ORDER BY julianday(ended_at) DESC, ended_at DESC, id DESC
        ) AS visit_rank
        FROM view_history WHERE item_type = 'comic'
    )
    WHERE visit_rank > 1
);

CREATE UNIQUE INDEX idx_view_history_comic
    ON view_history (item_id) WHERE item_type = 'comic' AND superseded = 0;
