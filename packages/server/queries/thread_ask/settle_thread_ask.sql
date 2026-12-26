UPDATE thread_ask
SET state = :state,
  settled_at = :atMs
WHERE (project_id = :project_id OR from_project = :project_id) AND id = :id AND state = 'open'
RETURNING 1 AS written
