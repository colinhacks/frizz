INSERT INTO thread_human_todo (project_id, thread_slug, item_id, done_at)
VALUES (:project_id, :slug, :itemId, :doneAt)
ON CONFLICT (project_id, thread_slug, item_id) DO UPDATE SET done_at = excluded.done_at
