UPDATE interaction_provider_delivery SET
  state = 'sent', attempts = attempts + 1, updated_at = :at, sent_at = :at
WHERE project_id = :project_id AND interaction_id = :interactionId AND state = 'queued'
  AND connection_epoch = :connectionEpoch AND rpc_request_id_json = :rpcRequestIdJson
RETURNING 1 AS written
