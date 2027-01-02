UPDATE session
SET indefinite_snooze_at = NULL,
  indefinite_snooze_crashed = 0
WHERE project_id = :project_id AND slug = :slug AND indefinite_snooze_at = :since
RETURNING 1 AS written
