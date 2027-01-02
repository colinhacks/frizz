UPDATE adoption_claim
SET state = 'spawned', pane_id = :pane_id, pane_pid = :pane_pid,
    session_created = :session_created, lease_expires_at_ms = :lease_expires_at_ms
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attempt_token
  AND state IN ('reserved', 'spawned')
  AND (
    pane_id IS NULL OR
    (pane_id = :pane_id AND pane_pid = :pane_pid AND session_created = :session_created)
  )
RETURNING 1 AS written
