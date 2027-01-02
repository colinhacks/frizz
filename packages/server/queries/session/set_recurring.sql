-- Every expression on the right reads the ORIGINAL row, so ONE statement decides whether this write is
-- a fresh arming or an edit: the generation survives exactly when the text AND the interval are both
-- unchanged. That is what makes a bare trigger flip non-destructive.
--
-- The three fired-stamps clear ASYMMETRICALLY, and deliberately. A prompt edit invalidates all three
-- (the words that fired are gone). An interval-only change invalidates only the SCHEDULE's clock — the
-- rest and post-compaction triggers have no cadence for the interval to describe, so wiping their
-- "last sent" readout would be a lie about when the operator's text last reached the worker.
UPDATE session SET
  recurring_prompt = :prompt::nullable(text),
  recurring_interval_ms = CASE WHEN :intervalMs::nullable(int) IS NULL THEN NULL ELSE :intervalMs::nullable(int) END,
  recurring_on_rest = :onRest,
  recurring_on_schedule = :onSchedule,
  recurring_on_compact = :onCompact,
  recurring_armed_at = CASE
    WHEN :prompt::nullable(text) IS NULL THEN NULL
    WHEN recurring_armed_at IS NOT NULL AND recurring_prompt IS :prompt::nullable(text)
      AND recurring_interval_ms IS :intervalMs::nullable(int) THEN recurring_armed_at
    ELSE :armedAt END,
  recurring_rest_fired_at = CASE
    WHEN :prompt::nullable(text) IS NULL THEN NULL
    WHEN recurring_armed_at IS NOT NULL AND recurring_prompt IS :prompt::nullable(text) THEN recurring_rest_fired_at
    ELSE NULL END,
  recurring_schedule_fired_at = CASE
    WHEN :prompt::nullable(text) IS NULL THEN NULL
    WHEN recurring_armed_at IS NOT NULL AND recurring_prompt IS :prompt::nullable(text)
      AND recurring_interval_ms IS :intervalMs::nullable(int) THEN recurring_schedule_fired_at
    ELSE NULL END,
  recurring_compact_fired_at = CASE
    WHEN :prompt::nullable(text) IS NULL THEN NULL
    WHEN recurring_armed_at IS NOT NULL AND recurring_prompt IS :prompt::nullable(text) THEN recurring_compact_fired_at
    ELSE NULL END
WHERE project_id = :project_id AND slug = :slug
  AND (:sessionId::nullable(text) IS NULL OR (session_id = :sessionId::nullable(text) AND runtime_generation = :generation))
RETURNING 1 AS written
