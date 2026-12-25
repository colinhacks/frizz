SELECT *
FROM thread_ask
WHERE project_id = :project_id AND state = 'open' AND thread_slug = :from
ORDER BY asked_at, rowid
