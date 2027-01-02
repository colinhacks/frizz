SELECT * FROM codex_app_server_session
WHERE project_id = :project_id AND (state = 'active' OR (state = 'detached' AND current_turn_id IS NOT NULL))
