SELECT id, thread_slug
FROM thread_question
WHERE project_id = :project_id AND moved_to = :id
LIMIT 1
