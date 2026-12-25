UPDATE session SET transcript_id = :transcriptId
WHERE project_id = :project_id AND slug = :slug
  AND (:sessionId::nullable(text) IS NULL OR (session_id = :sessionId::nullable(text) AND runtime_generation = :generation))
RETURNING 1 AS written
