UPDATE session
SET recurring_prompt = NULL,
  recurring_on_rest = 0,
  recurring_on_schedule = 0,
  recurring_on_compact = 0,
  recurring_interval_ms = NULL, recurring_armed_at = NULL, recurring_rest_fired_at = NULL,
  recurring_schedule_fired_at = NULL, recurring_compact_fired_at = NULL
WHERE project_id = :project_id AND slug = :from
