SELECT *
FROM thread_timer
WHERE project_id = :project_id AND thread_slug = :slug AND state = 'armed'
ORDER BY fire_at, id
