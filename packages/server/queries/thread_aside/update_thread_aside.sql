UPDATE thread_aside
SET status = :status,
  answer = :answer,
  steps = :steps,
  error = :error
WHERE project_id = :project_id AND id = :id
RETURNING 1 AS written
