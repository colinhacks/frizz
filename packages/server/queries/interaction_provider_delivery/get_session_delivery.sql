SELECT d.* FROM interaction_provider_delivery d
JOIN interaction_journal j ON j.id = d.interaction_id
WHERE d.interaction_id = :interactionId AND j.project_id = :projectId
  AND j.thread_slug = :threadSlug AND j.session_id = :sessionId
  AND d.project_id = j.project_id AND d.project_id = COALESCE(:project_id::nullable(text), d.project_id)
