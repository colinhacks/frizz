SELECT COUNT(*) AS count FROM wake_delivery
WHERE project_id = :project_id AND state IN ('delivered', 'superseded', 'exhausted')
