SELECT * FROM interaction_journal
WHERE project_id = :projectId AND thread_slug = :threadSlug AND session_id = :sessionId AND lifecycle = 'pending'
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
ORDER BY created_at ASC, id ASC LIMIT :limit
