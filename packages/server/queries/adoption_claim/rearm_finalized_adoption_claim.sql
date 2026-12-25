UPDATE adoption_claim
SET attempt_token = :attempt_token, state = 'reserved', reserved_at_ms = :reserved_at_ms,
    lease_expires_at_ms = :lease_expires_at_ms, recovery_token = NULL,
    pane_id = NULL, pane_pid = NULL, session_created = NULL, finalized_at_ms = NULL
WHERE project_id = :project_id AND slug = :slug AND session_id = :session_id AND attempt_token = :previous_attempt_token
  AND state = 'finalized'
  AND EXISTS (
    SELECT 1 FROM session
    WHERE session.project_id = adoption_claim.project_id AND session.slug = adoption_claim.slug
      AND session.session_id = adoption_claim.session_id
  )
RETURNING 1 AS written
