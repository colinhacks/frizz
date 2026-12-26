INSERT OR IGNORE INTO tombstone (project_id, transcript_id, slug, forgotten_at)
VALUES (:project_id, :transcriptId, :slug, :at)
