UPDATE adoption_claim
SET state = 'finalized', recovery_token = NULL,
    pane_id = NULL, pane_pid = NULL, session_created = NULL,
    finalized_at_ms = COALESCE(finalized_at_ms, reserved_at_ms)
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attemptToken AND state = 'recovering'
  AND recovery_token = :recoveryToken
  AND EXISTS (
    SELECT 1 FROM session
    WHERE session.project_id = adoption_claim.project_id AND session.slug = adoption_claim.slug
      AND session.session_id = adoption_claim.session_id
  )
RETURNING 1 AS written
