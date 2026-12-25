SELECT * FROM interaction_provider_delivery WHERE interaction_id = :interactionId
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
