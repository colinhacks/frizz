UPDATE interaction_provider_delivery SET
  state = 'cancelled', updated_at = :at, acknowledged_at = :at
WHERE project_id = :project_id AND interaction_id = :interactionId AND state IN ('awaiting-user', 'queued', 'sent')
RETURNING 1 AS written
