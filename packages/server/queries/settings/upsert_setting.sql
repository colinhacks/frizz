INSERT INTO settings (project_id, key, value)
VALUES (:project_id, :key, :value)
ON CONFLICT(project_id, key) DO UPDATE
SET value = excluded.value
