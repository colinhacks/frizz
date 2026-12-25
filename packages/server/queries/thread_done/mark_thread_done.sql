INSERT INTO thread_done (project_id, thread_slug, body, done_at, archive_at_rest)
VALUES (:project_id, :slug, :body, :atMs, :archiveAtRest)
ON CONFLICT(project_id, thread_slug) DO UPDATE
SET body = excluded.body,
  done_at = excluded.done_at,
  archive_at_rest = excluded.archive_at_rest
