-- Gated on the LOCK, not on title_auto: a caller-supplied dispatch title (`Investigate acme/app#391`,
-- a parent agent's guess) is unlocked, so the worker's own title supersedes it. title_auto is left
-- alone — the row's DISPLAY provenance is unchanged by which machine produced the current text.
-- `title_agent` IS moved, because it describes the text this statement is writing: the worker's own
-- name. It is what lets the display trust a persisted codex title once the live telemetry is gone.
UPDATE session SET title = :title, title_agent = 1
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId AND agent_session_id IS :agentSessionId::nullable(text)
  AND runtime_generation = :runtimeGeneration AND title_locked = 0
RETURNING 1 AS written
