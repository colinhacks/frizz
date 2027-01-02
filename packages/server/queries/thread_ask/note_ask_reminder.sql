UPDATE thread_ask
SET reminders = reminders + 1,
  reminded_rest = :restMs::nullable(int)
WHERE project_id = :project_id AND id = :id AND state = 'open' AND reminded_rest IS NOT :restMs::nullable(int)
RETURNING 1 AS written
