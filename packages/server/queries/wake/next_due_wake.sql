SELECT * FROM wake_delivery
WHERE project_id = :project_id AND state = 'pending' AND next_attempt_at <= :now AND attempts < :maxAttempts
ORDER BY next_attempt_at, created_at, id
LIMIT 1
