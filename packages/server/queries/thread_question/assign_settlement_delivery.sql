UPDATE thread_question
SET delivery_id = :deliveryId
WHERE project_id = :project_id AND id = :id AND delivered = 0
RETURNING 1 AS written
