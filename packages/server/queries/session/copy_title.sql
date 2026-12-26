-- The title travels with its provenance, so a worker title stays the worker's to change and a human's
-- stays locked: the new thread is the same work under the same name. Only onto a caller whose own name
-- is still the machine's (takeOverThreadTxn decides).
UPDATE session
SET title = src.title,
  title_auto = src.title_auto,
  title_locked = src.title_locked,
  title_agent = src.title_agent
FROM (SELECT title, title_auto, title_locked, title_agent FROM session
      WHERE project_id = :project_id AND slug = :from AND title IS NOT NULL) AS src
WHERE session.project_id = :project_id AND session.slug = :to
