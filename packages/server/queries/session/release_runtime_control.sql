UPDATE session SET runtime_control = NULL
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId AND runtime_generation = :runtimeGeneration
  AND runtime_control = :runtimeControl AND runtime_control_revision = :runtimeControlRevision
RETURNING 1 AS written
