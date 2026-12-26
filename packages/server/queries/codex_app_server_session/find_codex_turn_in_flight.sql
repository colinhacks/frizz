SELECT 1 FROM codex_app_server_session
WHERE project_id = :project_id AND state = 'active' AND connection_epoch = :connectionEpoch AND current_turn_id IS NOT NULL
LIMIT 1
