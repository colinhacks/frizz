UPDATE session
SET permission_mode = :permissionMode::nullable(text)
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId
  AND runtime_generation = :generation AND permission_mode IS NOT :permissionMode::nullable(text)
RETURNING 1 AS written
