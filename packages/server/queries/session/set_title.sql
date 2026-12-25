-- Both human-title writers LOCK as they write: the text, the "not a guess" flag, and the lock move in
-- one statement, so no concurrent tail tick can land a backend auto-title between them.
UPDATE session
SET title = :title,
  title_auto = 0,
  title_locked = 1,
  title_agent = 0
WHERE project_id = :project_id AND slug = :slug
