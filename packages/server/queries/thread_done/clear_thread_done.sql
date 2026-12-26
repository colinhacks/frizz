DELETE FROM thread_done WHERE project_id = :project_id AND thread_slug = :slug
RETURNING 1 AS written
