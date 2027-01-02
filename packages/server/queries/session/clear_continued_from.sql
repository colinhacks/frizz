UPDATE session
SET continued_from_slug = NULL,
  continued_at = NULL
WHERE project_id = :project_id AND continued_from_slug = :continuedFromSlug
