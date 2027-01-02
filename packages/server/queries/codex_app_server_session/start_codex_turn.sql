UPDATE codex_app_server_session SET current_turn_id = :turnId, updated_at = :at
WHERE project_id = :project_id AND frizz_session_id = :sessionId AND thread_slug = :threadSlug
  AND connection_epoch = :connectionEpoch AND state = 'active'
  AND (current_turn_id IS NULL OR current_turn_id = :turnId)
RETURNING 1 AS written
