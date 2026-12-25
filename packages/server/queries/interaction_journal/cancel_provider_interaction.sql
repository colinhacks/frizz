UPDATE interaction_journal SET
  lifecycle = 'cancelled', record_revision = record_revision + 1,
  cancellation_reason = 'provider-cancelled', updated_at = :at, completed_at = :at
WHERE id = :id AND lifecycle = 'pending' AND project_id = COALESCE(:project_id::nullable(text), project_id)
RETURNING 1 AS written
