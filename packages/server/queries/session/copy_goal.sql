-- The goal is COPIED as a fresh arming (armed now, nothing fired yet) onto a caller with none, then
-- cleared on the source. A caller that already has a goal of its own keeps it.
UPDATE session SET
  recurring_prompt = src.recurring_prompt,
  recurring_on_rest = src.recurring_on_rest,
  recurring_on_schedule = src.recurring_on_schedule,
  recurring_on_compact = src.recurring_on_compact,
  recurring_interval_ms = src.recurring_interval_ms,
  recurring_armed_at = :at,
  recurring_rest_fired_at = NULL,
  recurring_schedule_fired_at = NULL,
  recurring_compact_fired_at = NULL
FROM (SELECT recurring_prompt, recurring_on_rest, recurring_on_schedule, recurring_on_compact, recurring_interval_ms
      FROM session WHERE project_id = :project_id AND slug = :from) AS src
WHERE session.project_id = :project_id AND session.slug = :to
