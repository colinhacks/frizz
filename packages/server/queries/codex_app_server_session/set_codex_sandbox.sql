UPDATE codex_app_server_session
SET sandbox = :sandbox,
  updated_at = :at
WHERE project_id = :project_id AND codex_thread_id = :codexThreadId
