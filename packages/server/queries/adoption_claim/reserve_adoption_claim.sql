INSERT INTO adoption_claim (
  project_id, slug, attempt_token, session_id, state, reserved_at_ms, lease_expires_at_ms,
  recovery_token, pane_id, pane_pid, session_created, finalized_at_ms
)
SELECT :project_id, :slug, :attempt_token, :session_id, 'reserved', :reserved_at_ms, :lease_expires_at_ms,
       NULL, NULL, NULL, NULL, NULL
WHERE NOT EXISTS (SELECT 1 FROM session WHERE project_id = :project_id AND slug = :slug)
  AND NOT EXISTS (
    SELECT 1
    FROM adoption_retired_attempt
    WHERE project_id = :project_id AND attempt_token = :attempt_token
  )
ON CONFLICT DO NOTHING
RETURNING 1 AS written
