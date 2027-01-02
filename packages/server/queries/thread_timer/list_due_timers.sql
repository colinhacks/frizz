SELECT *
FROM thread_timer
WHERE project_id = :project_id AND state = 'armed' AND fire_at <= :nowMs
ORDER BY fire_at, id
