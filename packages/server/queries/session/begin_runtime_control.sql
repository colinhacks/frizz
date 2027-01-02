UPDATE session
SET runtime_control = :kind, runtime_control_revision = runtime_control_revision + 1
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId
  AND agent_session_id IS :agentSessionId::nullable(text) AND runtime_generation = :runtimeGeneration
  AND runtime_control IS NULL AND permission_pending IS NULL
  AND profile_pending_model IS NULL AND profile_pending_effort IS NULL
RETURNING 1 AS written
