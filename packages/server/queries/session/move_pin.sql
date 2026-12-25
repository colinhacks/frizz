UPDATE session SET pinned_at = src.pinned_at
FROM (SELECT pinned_at FROM session WHERE project_id = :project_id AND slug = :from AND pinned_at IS NOT NULL) AS src
WHERE session.project_id = :project_id AND session.slug = :to
