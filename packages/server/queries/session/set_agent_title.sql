-- The WORKER's own considered name for its thread, from `frizzctl title`. Writes exactly what the
-- auto-title CAS writes — the text plus `title_agent = 1`, gated on the LOCK so a human rename always
-- outranks it — but keyed on the SLUG alone. The caller is the live worker's own MCP server, which
-- knows the slug frizz stamped into its env and nothing about the session id underneath it; that env
-- survives every resume, while the session id does not.
UPDATE session SET title = :title, title_agent = 1
WHERE project_id = :project_id AND slug = :slug AND title_locked = 0
RETURNING 1 AS written
