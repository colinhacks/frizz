DELETE FROM adoption_claim
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId AND attempt_token = :attemptToken AND state = 'finalized'
RETURNING 1 AS written
