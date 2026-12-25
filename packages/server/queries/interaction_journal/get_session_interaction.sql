SELECT * FROM interaction_journal
WHERE id = :id AND project_id = :projectId AND thread_slug = :threadSlug AND session_id = :sessionId
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
