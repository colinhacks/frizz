UPDATE thread_ask
SET deferred_at = :atMs
WHERE project_id = :project_id AND id = :id AND state = 'open'
RETURNING 1 AS written
