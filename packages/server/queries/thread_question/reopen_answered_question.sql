UPDATE thread_question
SET state = 'open',
  answer = NULL,
  settled_at = NULL,
  delivered = 0,
  delivery_id = NULL
WHERE project_id = :project_id AND id = :id AND thread_slug = :slug AND state = 'answered'
RETURNING 1 AS written
