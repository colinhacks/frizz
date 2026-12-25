UPDATE interaction_provider_delivery SET
  state = 'cancelled', updated_at = :at, acknowledged_at = :at
WHERE state = 'awaiting-user'
  AND project_id = COALESCE(:project_id::nullable(text), project_id) AND interaction_id IN (
  SELECT id FROM interaction_journal WHERE lifecycle = 'expired'
    AND project_id = COALESCE(:project_id::nullable(text), project_id)
)
