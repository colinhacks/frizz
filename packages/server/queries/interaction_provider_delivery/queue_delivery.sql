UPDATE interaction_provider_delivery SET
  state = 'queued', response_id = :responseId,
  provider_response_json = :providerResponseJson, resolution_json = :resolutionJson,
  updated_at = :at
WHERE project_id = :project_id AND interaction_id = :interactionId AND state = 'awaiting-user'
RETURNING 1 AS written
