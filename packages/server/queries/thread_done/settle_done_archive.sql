UPDATE thread_done
SET archive_at_rest = 0
WHERE project_id = :project_id AND thread_slug = :slug AND archive_at_rest = 1
RETURNING 1 AS written
