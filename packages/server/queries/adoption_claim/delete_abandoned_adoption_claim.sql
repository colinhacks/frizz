DELETE FROM adoption_claim
WHERE project_id = :project_id AND slug = :slug AND attempt_token = :attemptToken AND state IN ('reserved', 'spawned')
RETURNING 1 AS written
