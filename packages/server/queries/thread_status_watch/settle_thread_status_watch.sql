UPDATE thread_status_watch SET state = :state, settled_at = :settledAtMs
WHERE project_id = :project_id AND id = :id AND state = 'armed'
RETURNING 1 AS written
