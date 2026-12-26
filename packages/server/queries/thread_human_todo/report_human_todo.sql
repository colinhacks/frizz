-- COALESCE keeps the instant of the human's own tick: a tick no later than its report is what
-- human-todos.ts reads as the one that report covered.
INSERT INTO thread_human_todo (project_id, thread_slug, item_id, done_at, reported_at)
VALUES (:project_id, :slug, :itemId, :doneAt, :doneAt)
ON CONFLICT (project_id, thread_slug, item_id) DO UPDATE SET
  done_at = CASE WHEN excluded.done_at IS NULL THEN NULL ELSE COALESCE(thread_human_todo.done_at, excluded.done_at) END,
  reported_at = excluded.reported_at
