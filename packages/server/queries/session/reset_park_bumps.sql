UPDATE session SET park_bumps = 0, park_bump_anchor = NULL
WHERE project_id = :project_id AND slug = :slug AND park_bumps > 0
