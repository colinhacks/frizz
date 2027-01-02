UPDATE session
SET exited = :exited,
  permission_mode = :permissionMode,
  permission_pending = :permissionPending::nullable(text),
  control_error = :controlError,
    runtime_control = CASE
      WHEN :permissionPending::nullable(text) IS NULL AND runtime_control = 'permission' THEN NULL
      ELSE runtime_control
    END
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId
  AND runtime_generation = :generation AND permission_pending IS :expectedPending::nullable(text)
  AND runtime_control IS :expectedControl::nullable(text)
RETURNING 1 AS written
