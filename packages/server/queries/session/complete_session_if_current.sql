UPDATE session
SET exited = 1,
  state = 'archived',
  archived = 1,
  unread = 0,
  snoozed_until = NULL,
  snooze_prompt = NULL,
  indefinite_snooze_at = NULL,
  indefinite_snooze_crashed = 0,
  archived_at = CASE WHEN state = 'archived' AND archived_at IS NOT NULL THEN archived_at ELSE :at END
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId AND runtime_generation = :generation
RETURNING 1 AS written
