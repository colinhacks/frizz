UPDATE session
SET title = :title,
  title_auto = 0,
  title_locked = 1,
  title_agent = 0
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId
  AND title IS :expectedTitle::nullable(text) AND title_auto = :titleAuto
RETURNING 1 AS written
