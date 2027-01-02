SELECT COUNT(*) AS threads, COUNT(current_turn_id) AS mid_turn FROM codex_app_server_session
WHERE project_id = :project_id AND ephemeral = 0
