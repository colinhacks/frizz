UPDATE adoption_claim
SET lease_expires_at_ms = :leaseExpiresAtMs
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attemptToken AND state IN ('reserved', 'spawned')
  AND recovery_token IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM adoption_retired_attempt
    WHERE adoption_retired_attempt.project_id = adoption_claim.project_id AND attempt_token = adoption_claim.attempt_token
  )
RETURNING 1 AS written
