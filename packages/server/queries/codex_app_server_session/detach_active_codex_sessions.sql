UPDATE codex_app_server_session SET state = 'detached', updated_at = :at
WHERE project_id = :project_id AND state = 'active'
