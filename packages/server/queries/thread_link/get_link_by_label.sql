SELECT target
FROM thread_link
WHERE project_id = :project_id AND thread_slug = :to AND label = :label
