UPDATE pr_watch SET state = 'settled', settled_at = :settledAtMs
WHERE project_id = :project_id AND id = :id AND state = 'armed'
RETURNING 1 AS written
