UPDATE interaction_provider_delivery SET
  state = 'queued', response_id = :responseId,
  provider_response_json = :providerResponseJson, resolution_json = :resolutionJson,
  updated_at = :at
WHERE interaction_id = :interactionId AND state = 'awaiting-user'
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
RETURNING 1 AS written
