SELECT *
FROM thread_ask
WHERE from_project = :project_id AND state = 'open'
ORDER BY asked_at, rowid
