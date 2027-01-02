UPDATE thread_question
SET spec = :spec
WHERE project_id = :project_id AND id = :id AND thread_slug = :slug AND state = 'open'
RETURNING 1 AS written
