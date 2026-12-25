SELECT d.* FROM interaction_provider_delivery d
JOIN interaction_journal j ON j.id = d.interaction_id
WHERE d.provider = :provider AND d.connection_epoch = :connectionEpoch AND d.state = 'queued' AND j.lifecycle = 'pending'
  AND d.project_id = COALESCE(:project_id::nullable(text), d.project_id)
ORDER BY d.created_at ASC, d.interaction_id ASC
