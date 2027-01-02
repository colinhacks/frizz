DELETE FROM thread_worktree
WHERE project_id = :project_id AND thread_slug = :slug AND (id = :idOrPath OR path = :idOrPath)
RETURNING 1 AS written
