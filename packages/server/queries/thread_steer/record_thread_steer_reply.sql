UPDATE thread_steer SET replied_at = :atMs
WHERE project_id = :project_id AND thread_slug = :slug AND to_project = :fromProject AND to_slug = :fromSlug
  AND sent_at <= :atMs AND (replied_at IS NULL OR replied_at < sent_at)
RETURNING 1 AS written
