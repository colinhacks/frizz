DELETE FROM thread_inbox
WHERE project_id = :project_id AND thread_slug = :slug AND session_id = :session
  AND delivery_id = :id AND accepted_at IS NULL AND mark IS NULL
