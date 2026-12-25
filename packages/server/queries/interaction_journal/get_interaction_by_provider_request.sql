SELECT * FROM interaction_journal
WHERE project_id = :projectId AND thread_slug = :threadSlug AND session_id = :sessionId
  AND session_epoch = :sessionEpoch AND provider = :provider AND provider_request_id = :providerRequestId
  AND project_id = COALESCE(:project_id::nullable(text), project_id)
