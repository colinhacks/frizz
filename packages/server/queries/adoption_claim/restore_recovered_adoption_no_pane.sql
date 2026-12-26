UPDATE adoption_claim
SET state = 'finalized', recovery_token = NULL,
    pane_id = NULL, pane_pid = NULL, session_created = NULL,
    finalized_at_ms = COALESCE(finalized_at_ms, reserved_at_ms)
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attemptToken AND state = 'recovering'
  AND recovery_token = :recoveryToken
  AND session_id = (SELECT session_id FROM session WHERE project_id = :project_id AND slug = :slug)
RETURNING 1 AS written
