DELETE FROM thread_aside WHERE project_id = :project_id AND thread_slug = :threadSlug AND id IN (
  SELECT id FROM thread_aside WHERE project_id = :project_id AND thread_slug = :threadSlug
  ORDER BY asked_at DESC, rowid DESC LIMIT -1 OFFSET :keep
)
