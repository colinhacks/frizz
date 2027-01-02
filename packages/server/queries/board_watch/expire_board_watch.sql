UPDATE board_watch SET state = 'expired', settled_at = :settledAtMs
WHERE project_id = :project_id AND id = :id AND state = 'armed'
RETURNING 1 AS written
