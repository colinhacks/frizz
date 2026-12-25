UPDATE session
SET runtime_generation = runtime_generation + 1, spawned_at = :spawnedAt, exited = 0
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId
  AND runtime_generation = :runtimeGeneration AND permission_pending IS :permissionPending::nullable(text)
  AND runtime_control IS :runtimeControl::nullable(text)
RETURNING 1 AS written
