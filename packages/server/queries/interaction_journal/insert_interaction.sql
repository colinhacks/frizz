INSERT INTO interaction_journal (
  id, schema_version, project_id, thread_slug, session_id, session_epoch, capability_revision,
  provider, provider_request_id, kind, request_json, lifecycle, record_revision,
  created_at, updated_at, expires_at
) VALUES (
  :id, :schemaVersion, :projectId, :threadSlug, :sessionId, :sessionEpoch, :capabilityRevision,
  :provider, :providerRequestId, :kind, :requestJson, 'pending', 0,
  :createdAt, :createdAt, :expiresAt
)
ON CONFLICT (project_id, thread_slug, session_id, session_epoch, provider, provider_request_id)
DO NOTHING
RETURNING 1 AS written
