INSERT INTO thread_worktree (project_id, id, thread_slug, path, base, created_at)
VALUES (:project_id, :id, :slug, :path, :base, :createdAtMs)
ON CONFLICT (project_id, thread_slug, path) DO UPDATE
SET base = COALESCE(excluded.base, thread_worktree.base)
RETURNING *
