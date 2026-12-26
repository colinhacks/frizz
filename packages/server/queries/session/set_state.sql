-- Every CASE reads the row as it was before the update. Archiving stamps `archived_at`, the Done band's
-- order key, with the instant it is handed, unless the row is ALREADY archived with one (a second Mark as
-- done does not move the row to the top of Done); opening clears it. Archiving also ends the snooze.
UPDATE session SET
  state = :state,
  archived = :archived,
  unread = CASE WHEN :archived = 1 THEN 0 ELSE unread END,
  snoozed_until = CASE WHEN :archived = 1 THEN NULL ELSE snoozed_until END,
  snooze_prompt = CASE WHEN :archived = 1 THEN NULL ELSE snooze_prompt END,
  indefinite_snooze_at = CASE WHEN :archived = 1 THEN NULL ELSE indefinite_snooze_at END,
  archived_at = CASE
    WHEN :archived = 0 THEN NULL
    WHEN state = 'archived' AND archived_at IS NOT NULL THEN archived_at
    ELSE :at END
WHERE project_id = :project_id AND slug = :slug
  AND (:sessionId::nullable(text) IS NULL OR (session_id = :sessionId::nullable(text) AND runtime_generation = :generation))
RETURNING 1 AS written
