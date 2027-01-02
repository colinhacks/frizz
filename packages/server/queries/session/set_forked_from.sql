UPDATE session
SET forked_from_slug = :fromSlug,
  forked_at = :at,
  fork_cut_at = :cutAt
WHERE project_id = :project_id AND slug = :slug
