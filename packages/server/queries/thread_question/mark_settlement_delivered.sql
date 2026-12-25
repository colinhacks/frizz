UPDATE thread_question
SET delivered = 1
WHERE project_id = :project_id AND id = :id AND delivered = 0
RETURNING 1 AS written
