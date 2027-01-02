SELECT codex_thread_id
FROM codex_app_server_session
WHERE project_id = :project_id AND thread_slug = :threadSlug AND frizz_session_id = :sessionId
