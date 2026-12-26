UPDATE adoption_claim
SET state = 'recovering', recovery_token = :recoveryToken, lease_expires_at_ms = :leaseExpiresAtMs
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attemptToken AND state != 'finalized' AND lease_expires_at_ms <= :nowMs
RETURNING 1 AS written
