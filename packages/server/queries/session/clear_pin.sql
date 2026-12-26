UPDATE session SET pinned_at = NULL WHERE project_id = :project_id AND slug = :from
