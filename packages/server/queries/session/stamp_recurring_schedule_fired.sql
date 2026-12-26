UPDATE session SET recurring_schedule_fired_at = :firedAt
WHERE project_id = :project_id AND slug = :slug AND recurring_armed_at = :armedAt
RETURNING 1 AS written
