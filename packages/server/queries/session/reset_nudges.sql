UPDATE session SET signoff_nudges = 0, signoff_nudge_anchor = NULL
WHERE project_id = :project_id AND slug = :slug AND signoff_nudges > 0
