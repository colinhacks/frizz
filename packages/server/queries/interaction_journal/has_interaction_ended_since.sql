SELECT EXISTS (
  SELECT 1 FROM interaction_journal
  WHERE project_id = :projectId AND thread_slug = :threadSlug AND session_id = :sessionId
    AND lifecycle != 'pending' AND completed_at >= :since
    AND project_id = COALESCE(:project_id::nullable(text), project_id)
) AS found
