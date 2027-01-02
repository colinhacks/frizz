SELECT thread_slug, item_id, done_at, reported_at
FROM thread_human_todo
WHERE project_id = :project_id
ORDER BY thread_slug, item_id
