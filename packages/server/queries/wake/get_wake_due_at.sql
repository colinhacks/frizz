SELECT MAX(next_attempt_at) AS at FROM wake_delivery
WHERE project_id = :project_id AND thread_slug = :slug
  AND ((state = 'pending' AND attempts = 0) OR (state = 'leased' AND attempts = 1))
