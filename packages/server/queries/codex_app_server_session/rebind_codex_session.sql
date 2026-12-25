UPDATE codex_app_server_session SET
  codex_session_id = :codexSessionId, capability_revision = :capabilityRevision,
  connection_epoch = :connectionEpoch, state = 'active', current_turn_id = NULL, updated_at = :at, sandbox = :sandbox
WHERE project_id = :project_id AND frizz_session_id = :sessionId AND thread_slug = :threadSlug
  AND codex_thread_id = :codexThreadId
