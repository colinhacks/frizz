SELECT * FROM wake_delivery
WHERE project_id = :project_id AND state IN ('pending', 'leased')
ORDER BY created_at, id
