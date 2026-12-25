SELECT * FROM interaction_journal WHERE project_id = :projectId AND response_id = :responseId
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
LIMIT 1
