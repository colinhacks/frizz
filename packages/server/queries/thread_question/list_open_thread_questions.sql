SELECT *
FROM thread_question
WHERE project_id = :project_id AND state = 'open'
ORDER BY asked_at, rowid
