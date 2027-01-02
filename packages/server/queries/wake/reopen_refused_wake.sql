UPDATE wake_delivery SET
  state = 'pending', attempts = 0, next_attempt_at = :now, updated_at = :now,
  last_error = NULL, terminal_at = NULL
WHERE project_id = :project_id AND id = :id AND state = 'exhausted'
  AND sent_at IS NULL AND delivered_at IS NULL AND last_error = :error
RETURNING id
