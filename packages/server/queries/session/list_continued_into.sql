SELECT slug, title, continued_at
FROM session
WHERE project_id = :project_id AND continued_from_slug = :from
ORDER BY continued_at, slug
