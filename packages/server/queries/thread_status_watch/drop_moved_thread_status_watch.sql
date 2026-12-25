UPDATE thread_status_watch
SET state = 'dropped',
  settled_at = :atMs
WHERE project_id = :project_id AND id = :id AND state = 'armed'
