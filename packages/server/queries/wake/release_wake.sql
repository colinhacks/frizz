UPDATE wake_delivery SET
  state = 'pending', attempts = MAX(attempts - 1, 0), lease_owner = NULL, lease_until = NULL,
  next_attempt_at = :retryAt, last_error = :error, updated_at = :now
WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner AND sent_at IS NULL
RETURNING id
