UPDATE interaction_journal SET
  lifecycle = 'cancelled', record_revision = record_revision + 1,
  cancellation_reason = :reason, updated_at = :at, completed_at = :at
WHERE id = :id AND project_id = :project_id AND thread_slug = :threadSlug
  AND session_id = :sessionId AND lifecycle = 'pending'
RETURNING 1 AS written
