SELECT * FROM interaction_provider_delivery
WHERE provider = :provider AND connection_epoch = :connectionEpoch AND rpc_request_id_json = :rpcRequestIdJson
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
LIMIT 1
