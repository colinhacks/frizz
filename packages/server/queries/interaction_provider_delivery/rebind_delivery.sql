UPDATE interaction_provider_delivery SET
  connection_epoch = :connectionEpoch,
  rpc_request_id_json = :rpcRequestIdJson,
  state = CASE WHEN state = 'sent' AND response_id IS NOT NULL THEN 'queued' ELSE state END,
  updated_at = :at,
  sent_at = CASE WHEN state = 'sent' AND response_id IS NOT NULL THEN NULL ELSE sent_at END
WHERE interaction_id = :interactionId
  AND state IN ('awaiting-user', 'queued', 'sent')
  AND connection_epoch <= :connectionEpoch
  AND NOT (connection_epoch = :connectionEpoch AND rpc_request_id_json = :rpcRequestIdJson)
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
RETURNING 1 AS written
