SELECT 1 AS present FROM thread_inbox
WHERE project_id = :project_id AND thread_slug = :slug AND session_id = :session AND mark IS NULL
LIMIT 1
