UPDATE interaction_provider_delivery SET
  state = 'acknowledged', updated_at = :at, acknowledged_at = :at
WHERE interaction_id = :interactionId AND state = 'sent'
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
RETURNING 1 AS written
