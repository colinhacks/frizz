UPDATE wake_delivery SET
  state = 'superseded', lease_owner = NULL, lease_until = NULL, last_error = :reason,
  terminal_at = :now, updated_at = :now
WHERE project_id = :project_id AND id = :id AND state IN ('pending', 'leased')
RETURNING id
