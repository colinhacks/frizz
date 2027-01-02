SELECT id, label, target
FROM thread_link
WHERE project_id = :project_id AND thread_slug = :from
ORDER BY created_at, id
