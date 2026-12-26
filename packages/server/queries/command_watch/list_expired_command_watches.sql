SELECT *
FROM command_watch
WHERE project_id = :project_id AND state = 'armed' AND expires_at <= :nowMs
ORDER BY expires_at, id
