UPDATE session SET transcript_id = :transcriptId
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId AND runtime_generation = :generation
RETURNING 1 AS written
