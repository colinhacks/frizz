DELETE FROM adoption_claim
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attemptToken AND state = 'recovering'
  AND recovery_token = :recoveryToken
RETURNING 1 AS written
