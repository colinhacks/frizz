DELETE FROM thread_link WHERE project_id = :project_id AND thread_slug = :slug AND id = :id
RETURNING 1 AS written
