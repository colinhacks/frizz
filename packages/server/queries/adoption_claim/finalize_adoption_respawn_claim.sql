UPDATE adoption_claim
SET state = 'finalized', finalized_at_ms = :finalizedAtMs, recovery_token = NULL
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attemptToken AND session_id = :sessionId
  AND state IN ('reserved', 'spawned')
  AND session_id = (SELECT session_id FROM session WHERE project_id = :project_id AND slug = :slug)
RETURNING 1 AS written
