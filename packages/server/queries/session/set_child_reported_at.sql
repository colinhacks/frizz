UPDATE session
SET child_reported_at = :at,
  child_handoff_at = CASE WHEN :childHandoffAt THEN :at ELSE child_handoff_at END
WHERE project_id = :project_id AND slug = :slug
