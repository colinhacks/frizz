UPDATE interaction_journal SET
  lifecycle = 'cancelled', record_revision = record_revision + 1,
  cancellation_reason = :reason, updated_at = :at, completed_at = :at
WHERE id = :id AND project_id = :projectId AND thread_slug = :threadSlug
  AND session_id = :sessionId AND lifecycle = 'pending'
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
RETURNING 1 AS written
