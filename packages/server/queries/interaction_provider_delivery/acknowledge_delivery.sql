UPDATE interaction_provider_delivery SET
  state = 'acknowledged', updated_at = :at, acknowledged_at = :at
WHERE project_id = :project_id AND interaction_id = :interactionId AND state = 'sent'
RETURNING 1 AS written
