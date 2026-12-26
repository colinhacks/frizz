-- THE ONE WRITER OF THE HUMAN'S SNOOZE, whichever kind (shared ThreadSnooze): every column in one
-- statement, so a kind that replaces another can never leave the old one standing beside it. The guard is
-- for a write bound to the session the caller read.
UPDATE session SET snoozed_until = :until, snooze_prompt = :prompt, bg_snooze_rested_at = :since,
  indefinite_snooze_at = :since, indefinite_snooze_crashed = :crashed, undated_snooze_by_agent = :by_agent
WHERE project_id = :project_id AND slug = :slug
  AND (:session_id::nullable(text) IS NULL OR (session_id = :session_id::nullable(text) AND runtime_generation = :generation))
RETURNING 1 AS written
