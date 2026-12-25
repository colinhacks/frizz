UPDATE thread_question
SET state = 'withdrawn',
  settled_at = :atMs,
  moved_to = :movedTo
WHERE project_id = :project_id AND id = :id AND state = 'open'
