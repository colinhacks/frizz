UPDATE wake_delivery SET
  state = 'delivered', lease_owner = NULL, lease_until = NULL, last_error = NULL,
  delivered_at = :now, terminal_at = :now, updated_at = :now
WHERE project_id = :project_id AND id = :id AND state = 'leased' AND lease_owner = :owner
RETURNING id
