UPDATE codex_app_server_session SET
  codex_session_id = :codexSessionId, connection_epoch = :connectionEpoch, state = 'active', updated_at = :at, sandbox = :sandbox
WHERE project_id = :project_id AND frizz_session_id = :sessionId
