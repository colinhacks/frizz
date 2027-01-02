SELECT *
FROM command_watch
WHERE project_id = :project_id AND thread_slug = :slug
ORDER BY created_at, id
