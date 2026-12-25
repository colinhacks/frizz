SELECT * FROM wake_delivery
WHERE project_id = :project_id AND thread_slug = :slug AND session_id = :sessionId AND state = 'pending'
ORDER BY created_at, id
