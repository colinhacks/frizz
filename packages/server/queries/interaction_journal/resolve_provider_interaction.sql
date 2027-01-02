UPDATE interaction_journal SET
  lifecycle = 'resolved', record_revision = record_revision + 1,
  response_id = :responseId, response_json = :responseJson,
  cancellation_reason = NULL, updated_at = :resolvedAt, completed_at = :resolvedAt
WHERE project_id = :project_id AND id = :id AND lifecycle = 'pending'
  AND session_epoch = :sessionEpoch AND capability_revision = :capabilityRevision
RETURNING 1 AS written
