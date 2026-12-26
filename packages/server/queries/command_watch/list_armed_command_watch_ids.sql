SELECT id
FROM command_watch
WHERE project_id = :project_id AND thread_slug = :from AND state = 'armed'
