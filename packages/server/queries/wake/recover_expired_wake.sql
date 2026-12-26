UPDATE wake_delivery SET
  state = CASE WHEN attempts >= :maxAttempts THEN 'exhausted' ELSE 'pending' END,
  next_attempt_at = :retryAt,
  lease_owner = NULL,
  lease_until = NULL,
  last_error = :error,
  updated_at = :now,
  terminal_at = CASE WHEN attempts >= :maxAttempts THEN :now ELSE NULL END
WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_until <= :now
RETURNING id
