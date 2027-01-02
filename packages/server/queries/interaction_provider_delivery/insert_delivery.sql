INSERT INTO interaction_provider_delivery (
  interaction_id, project_id, provider, logical_request_id, request_method,
  connection_epoch, rpc_request_id_json, provider_context_json, state, created_at, updated_at
) VALUES (
  :interactionId, :projectId, :provider, :logicalRequestId, :method,
  :connectionEpoch, :rpcRequestIdJson, :providerContextJson, 'awaiting-user', :at, :at
)
