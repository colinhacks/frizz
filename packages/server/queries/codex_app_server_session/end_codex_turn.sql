UPDATE codex_app_server_session SET current_turn_id = NULL, auto_resume_count = 0, updated_at = :at
WHERE project_id = :project_id AND codex_thread_id = :codexThreadId
  AND connection_epoch = :connectionEpoch AND current_turn_id = :turnId
