SELECT *
FROM adoption_retired_attempt
WHERE project_id = :project_id
ORDER BY retired_at_ms, attempt_token
