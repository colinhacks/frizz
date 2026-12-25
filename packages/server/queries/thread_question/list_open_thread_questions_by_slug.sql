SELECT *
FROM thread_question
WHERE project_id = :project_id AND thread_slug = :slug AND state = 'open'
ORDER BY asked_at, rowid
