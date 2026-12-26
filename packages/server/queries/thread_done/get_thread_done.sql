SELECT body, done_at, archive_at_rest
FROM thread_done
WHERE project_id = :project_id AND thread_slug = :slug
