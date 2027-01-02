UPDATE codex_app_server_session
SET intended_sandbox = :sandbox,
  updated_at = :at
WHERE project_id = :project_id AND frizz_session_id = :sessionId AND thread_slug = :threadSlug
