UPDATE thread_question SET delivered = 0, delivery_id = NULL
WHERE project_id = :project_id AND id = :id AND thread_slug = :slug AND state = 'dismissed'
RETURNING 1 AS written
