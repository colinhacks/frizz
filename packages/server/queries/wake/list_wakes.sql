SELECT * FROM wake_delivery
WHERE project_id = :project_id
ORDER BY created_at, id
