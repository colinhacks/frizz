SELECT id
FROM thread_timer
WHERE project_id = :project_id AND thread_slug = :from AND state = 'armed'
