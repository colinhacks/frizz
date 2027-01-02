DELETE FROM adoption_claim
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId AND state = 'finalized'
