SELECT *
FROM thread_ask
WHERE from_project = :project_id AND state != 'open' AND from_slug = :slug
ORDER BY settled_at, rowid
