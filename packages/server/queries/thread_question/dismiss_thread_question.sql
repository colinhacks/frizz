UPDATE thread_question SET state = 'dismissed', settled_at = :atMs
WHERE project_id = :project_id AND id = :id AND state = 'open'
RETURNING 1 AS written
