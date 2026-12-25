UPDATE interaction_journal SET
  lifecycle = 'expired', record_revision = record_revision + 1,
  cancellation_reason = 'expired', updated_at = :at, completed_at = :at
WHERE lifecycle = 'pending' AND expires_at IS NOT NULL AND expires_at <= :at
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
  AND NOT EXISTS (
    SELECT 1 FROM interaction_provider_delivery d
    WHERE d.interaction_id = interaction_journal.id AND d.state IN ('queued', 'sent')
  )
