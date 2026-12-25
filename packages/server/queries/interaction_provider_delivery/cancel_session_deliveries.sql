UPDATE interaction_provider_delivery SET
  state = 'cancelled', updated_at = :at, acknowledged_at = :at
WHERE state IN ('awaiting-user', 'queued', 'sent')
  AND project_id = COALESCE(:project_id::nullable(text), project_id) AND interaction_id IN (
  SELECT id FROM interaction_journal
  WHERE thread_slug = :threadSlug AND session_id = :sessionId AND lifecycle = 'cancelled'
    AND project_id = COALESCE(:project_id::nullable(text), project_id)
)
