UPDATE codex_app_server_session
SET cwd = :cwd,
  updated_at = :at
WHERE project_id = :project_id AND frizz_session_id = :sessionId
