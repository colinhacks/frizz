UPDATE thread_ask
SET from_slug = :to,
  held_since = :atMs
WHERE from_project = :project_id AND id = :id AND state = 'open'
