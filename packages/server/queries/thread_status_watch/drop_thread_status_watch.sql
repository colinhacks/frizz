UPDATE thread_status_watch SET state = 'dropped', settled_at = :settledAtMs
WHERE project_id = :project_id AND id = :id AND thread_slug = :slug AND state = 'armed'
RETURNING 1 AS written
