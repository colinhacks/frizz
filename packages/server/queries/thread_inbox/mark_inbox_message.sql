UPDATE thread_inbox SET mark = :mark
WHERE project_id = :project_id AND thread_slug = :slug AND session_id = :session
  AND delivery_id = :id AND mark IS NULL
