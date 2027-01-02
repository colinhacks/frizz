UPDATE session SET last_read_at = :at, unread = 0 WHERE project_id = :project_id AND slug = :slug
