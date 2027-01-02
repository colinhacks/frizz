UPDATE thread_timer SET state = 'fired', settled_at = :settledAtMs
WHERE project_id = :project_id AND id = :id AND state = 'armed'
RETURNING 1 AS written
