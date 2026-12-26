SELECT slug, pinned_at
FROM session
WHERE project_id = :project_id AND pinned_at IS NOT NULL
ORDER BY pinned_at, slug
