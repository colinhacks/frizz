-- Bodies are left out: a list never needs them. `:all` lists the archived messages too.
SELECT seq, delivery_id AS id, sender, received_at AS "receivedAt", accepted_at AS "acceptedAt", preview, mark
FROM thread_inbox
WHERE project_id = :project_id AND thread_slug = :slug AND session_id = :session
  AND seq < :before AND (:all = 1 OR mark IS NULL)
ORDER BY seq DESC
LIMIT :limit
