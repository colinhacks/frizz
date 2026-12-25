UPDATE adoption_claim
SET state = 'finalized', finalized_at_ms = :finalizedAtMs, recovery_token = NULL
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attemptToken AND session_id = :sessionId
  AND state IN ('reserved', 'spawned')
  AND EXISTS (
    SELECT 1 FROM session
    WHERE session.project_id = adoption_claim.project_id AND session.slug = adoption_claim.slug
      AND session.session_id = adoption_claim.session_id
  )
RETURNING 1 AS written
