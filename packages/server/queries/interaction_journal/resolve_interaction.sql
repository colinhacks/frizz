UPDATE interaction_journal SET
  lifecycle = 'resolved', record_revision = record_revision + 1,
  response_id = :responseId, response_json = :responseJson,
  cancellation_reason = NULL, updated_at = :resolvedAt, completed_at = :resolvedAt
WHERE id = :id AND project_id = :projectId AND thread_slug = :threadSlug AND session_id = :sessionId
  AND lifecycle = 'pending' AND record_revision = :expectedRecordRevision
  AND session_epoch = :sessionEpoch AND capability_revision = :capabilityRevision
  AND (expires_at IS NULL OR expires_at > :resolvedAt)
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
RETURNING 1 AS written
