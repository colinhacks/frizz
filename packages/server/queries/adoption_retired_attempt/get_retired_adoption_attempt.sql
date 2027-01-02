SELECT *
FROM adoption_retired_attempt
WHERE project_id = :project_id AND attempt_token = :attemptToken
