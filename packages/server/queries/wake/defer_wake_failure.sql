UPDATE wake_delivery SET
  lease_until = :retryAt, last_error = :error, updated_at = :now
WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner
RETURNING id
