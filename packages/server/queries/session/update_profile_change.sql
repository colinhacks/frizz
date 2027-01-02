-- A profile change still under way: its next handoff, and the error holding it up, if any.
UPDATE session SET profile_handoff = :nextHandoff, control_error = :error
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId
  AND agent_session_id IS :agentSessionId::nullable(text) AND runtime_generation = :runtimeGeneration
  AND profile_revision = :profileRevision AND runtime_control = 'profile' AND runtime_control_revision = :runtimeControlRevision
  AND profile_pending_model = :profilePendingModel AND profile_pending_effort = :profilePendingEffort
  AND profile_handoff IS :profileHandoff::nullable(text)
RETURNING 1 AS written
