SELECT id, path
FROM thread_worktree
WHERE project_id = :project_id AND thread_slug = :from
ORDER BY created_at
