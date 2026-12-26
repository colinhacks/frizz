UPDATE session
SET permission_pending = :permissionMode
WHERE project_id = :project_id AND slug = :slug
