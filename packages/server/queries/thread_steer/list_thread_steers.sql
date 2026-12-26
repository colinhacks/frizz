SELECT thread_slug, to_project, to_slug, sent_at, replied_at
FROM thread_steer
WHERE project_id = :project_id AND thread_slug = :slug
ORDER BY sent_at, rowid
