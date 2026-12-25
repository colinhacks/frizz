UPDATE interaction_provider_delivery SET
  state = 'sent', attempts = attempts + 1, updated_at = :at, sent_at = :at
WHERE interaction_id = :interactionId AND state = 'queued'
  AND connection_epoch = :connectionEpoch AND rpc_request_id_json = :rpcRequestIdJson
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
RETURNING 1 AS written
