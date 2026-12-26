SELECT *
FROM thread_aside
WHERE project_id = :project_id AND thread_slug = :slug
ORDER BY asked_at DESC, rowid DESC
LIMIT :limit
