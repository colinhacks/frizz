DELETE FROM wake_delivery WHERE project_id = :project_id AND id IN (
  SELECT id FROM wake_delivery
  WHERE project_id = :project_id AND state IN ('delivered', 'superseded', 'exhausted')
  ORDER BY terminal_at, created_at, id
  LIMIT :limit
)
