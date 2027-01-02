UPDATE session
SET snoozed_until = NULL,
  snooze_prompt = NULL
WHERE project_id = :project_id AND slug = :slug
