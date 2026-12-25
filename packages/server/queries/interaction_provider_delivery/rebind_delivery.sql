UPDATE interaction_provider_delivery SET
  connection_epoch = :connectionEpoch,
  rpc_request_id_json = :rpcRequestIdJson,
  state = CASE WHEN state = 'sent' AND response_id IS NOT NULL THEN 'queued' ELSE state END,
  updated_at = :at,
  sent_at = CASE WHEN state = 'sent' AND response_id IS NOT NULL THEN NULL ELSE sent_at END
WHERE project_id = :project_id AND interaction_id = :interactionId
  AND state IN ('awaiting-user', 'queued', 'sent')
  AND connection_epoch <= :connectionEpoch
  AND NOT (connection_epoch = :connectionEpoch AND rpc_request_id_json = :rpcRequestIdJson)
RETURNING 1 AS written
