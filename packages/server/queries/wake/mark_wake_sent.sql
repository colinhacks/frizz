UPDATE wake_delivery SET
  sent_at = :now, lease_until = :confirmUntil, last_error = NULL, updated_at = :now
WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner
RETURNING id
