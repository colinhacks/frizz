UPDATE codex_app_server_session
SET auto_resumed_turn_id = :turnId,
  auto_resume_count = auto_resume_count + 1,
  updated_at = :at
WHERE project_id = :project_id AND frizz_session_id = :sessionId
