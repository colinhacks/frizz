INSERT OR IGNORE INTO adoption_retired_attempt (project_id, attempt_token, slug, session_id, retired_at_ms)
VALUES (:project_id, :attemptToken, :slug, :sessionId, :retiredAtMs)
