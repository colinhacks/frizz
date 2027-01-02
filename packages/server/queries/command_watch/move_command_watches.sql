UPDATE command_watch
SET thread_slug = :to
WHERE project_id = :project_id AND thread_slug = :from AND state = 'armed'
