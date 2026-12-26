UPDATE interaction_provider_delivery SET
  state = 'cancelled', updated_at = :at, acknowledged_at = :at
WHERE project_id = :project_id AND state = 'awaiting-user'
  AND interaction_id IN (SELECT id FROM interaction_journal WHERE project_id = :project_id AND lifecycle = 'expired')
