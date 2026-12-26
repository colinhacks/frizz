SELECT *
FROM thread_worktree
WHERE project_id = :project_id AND thread_slug = :threadSlug AND path = :path
