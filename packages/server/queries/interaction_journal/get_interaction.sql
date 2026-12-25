SELECT * FROM interaction_journal WHERE id = :id
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
