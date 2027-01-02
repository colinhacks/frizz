SELECT MAX(MAX(COALESCE(delivered_at, 0), COALESCE(sent_at, 0))) AS at
FROM wake_delivery WHERE project_id = :project_id AND thread_slug = :slug
