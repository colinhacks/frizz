UPDATE thread_ask
SET delivered_at = :atMs
WHERE (project_id = :project_id OR from_project = :project_id) AND id = :id
