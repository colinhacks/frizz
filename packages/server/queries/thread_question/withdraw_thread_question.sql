UPDATE thread_question SET state = 'withdrawn', settled_at = :atMs
WHERE project_id = :project_id AND id = :id AND thread_slug = :slug AND state = 'open'
RETURNING 1 AS written
