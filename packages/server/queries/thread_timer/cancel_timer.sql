UPDATE thread_timer SET state = 'cancelled', settled_at = :settledAtMs
WHERE project_id = :project_id AND id = :id AND thread_slug = :slug AND state = 'armed'
RETURNING 1 AS written
