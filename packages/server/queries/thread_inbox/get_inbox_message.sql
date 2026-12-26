SELECT delivery_id AS id, sender, received_at AS "receivedAt", accepted_at AS "acceptedAt", preview, mark, message
FROM thread_inbox
WHERE project_id = :project_id AND thread_slug = :slug AND session_id = :session
  AND delivery_id = :id
