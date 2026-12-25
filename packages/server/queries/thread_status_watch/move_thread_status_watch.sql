UPDATE thread_status_watch
SET thread_slug = :to
WHERE project_id = :project_id AND id = :id AND state = 'armed'
