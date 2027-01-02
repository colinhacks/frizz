INSERT INTO thread_inbox (project_id, thread_slug, session_id, seq, delivery_id, sender, received_at, preview, message)
VALUES (
  :project_id, :slug, :session,
  (SELECT COALESCE(MAX(seq), 0) + 1 FROM thread_inbox
   WHERE project_id = :project_id AND thread_slug = :slug AND session_id = :session),
  :id, :sender, :receivedAt, :preview, :message
)
ON CONFLICT(project_id, thread_slug, session_id, delivery_id) DO NOTHING
