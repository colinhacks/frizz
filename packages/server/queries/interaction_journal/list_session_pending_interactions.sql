SELECT * FROM interaction_journal WHERE thread_slug = :threadSlug AND session_id = :sessionId AND lifecycle = 'pending'
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
