SELECT id, spec, handle
FROM thread_question
WHERE project_id = :project_id AND thread_slug = :from AND state = 'open'
ORDER BY asked_at, id
