UPDATE interaction_journal SET
  lifecycle = 'cancelled', record_revision = record_revision + 1,
  cancellation_reason = :reason, updated_at = :at, completed_at = :at
WHERE thread_slug = :threadSlug AND session_id = :sessionId AND lifecycle = 'pending'
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
