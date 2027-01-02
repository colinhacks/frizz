UPDATE codex_app_server_session
SET state = 'detached', current_turn_id = NULL, updated_at = :at
WHERE project_id = :project_id AND thread_slug = :threadSlug AND frizz_session_id = :sessionId
