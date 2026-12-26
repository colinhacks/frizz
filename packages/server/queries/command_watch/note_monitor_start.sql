UPDATE command_watch SET runs = runs + 1, pid = :pid, pid_started_at = :pidStartedAt
WHERE project_id = :project_id AND id = :id AND state = 'armed' AND kind = 'monitor'
RETURNING 1 AS written
