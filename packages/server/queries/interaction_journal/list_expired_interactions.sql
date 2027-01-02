SELECT j.* FROM interaction_journal j
WHERE j.project_id = :project_id AND j.lifecycle = 'pending' AND j.expires_at IS NOT NULL AND j.expires_at <= :at
  AND NOT EXISTS (
    SELECT 1 FROM interaction_provider_delivery d
    WHERE d.interaction_id = j.id AND d.state IN ('queued', 'sent')
  )
