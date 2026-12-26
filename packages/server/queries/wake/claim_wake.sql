UPDATE wake_delivery SET
  state = 'leased', attempts = attempts + 1, lease_owner = :owner, lease_until = :leaseUntil,
  last_error = NULL, sent_at = NULL, updated_at = :now
WHERE project_id = :project_id AND id = :id AND state = 'pending' AND next_attempt_at <= :now AND attempts < :maxAttempts
RETURNING id
