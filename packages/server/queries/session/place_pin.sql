UPDATE session
SET pinned_at = :pinnedAt
WHERE project_id = :project_id AND slug = :slug AND pinned_at IS NOT NULL
