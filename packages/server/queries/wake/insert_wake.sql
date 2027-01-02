INSERT INTO wake_delivery (
  project_id, id, thread_slug, session_id, fence_id, hint_key, message, reason, state, attempts,
  next_attempt_at, lease_owner, lease_until, last_error, created_at, updated_at,
  delivered_at, terminal_at
) VALUES (
  :project_id, :id, :slug, :sessionId, :fenceId, :hintKey, :message, :reason, 'pending', 0,
  :notBefore, NULL, NULL, NULL, :now, :now, NULL, NULL
)
ON CONFLICT DO NOTHING
RETURNING id
