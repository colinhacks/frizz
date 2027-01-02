SELECT id, thread_slug, kind, at
FROM thread_human_interaction
WHERE project_id = :project_id AND thread_slug = :slug
ORDER BY at, rowid
