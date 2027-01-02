SELECT slug, title, continued_from_slug, continued_at
FROM session
WHERE project_id = :project_id AND slug = :to AND continued_from_slug IS NOT NULL
