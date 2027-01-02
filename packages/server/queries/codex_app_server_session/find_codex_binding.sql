SELECT 1 AS bound FROM codex_app_server_session
WHERE project_id = :project_id
  AND (thread_slug = :threadSlug OR frizz_session_id = :sessionId OR codex_thread_id = :codexThreadId::nullable(text))
LIMIT 1
