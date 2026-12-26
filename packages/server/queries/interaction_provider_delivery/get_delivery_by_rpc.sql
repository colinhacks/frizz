SELECT * FROM interaction_provider_delivery
WHERE project_id = :project_id AND provider = :provider AND connection_epoch = :connectionEpoch
  AND rpc_request_id_json = :rpcRequestIdJson
LIMIT 1
