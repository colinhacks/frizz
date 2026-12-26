SELECT *
FROM thread_watch
WHERE project_id = :project_id AND thread_slug = :threadSlug AND kind = :kind AND target = :target AND state = 'armed'
LIMIT 1
