INSERT INTO thread_link (project_id, id, thread_slug, kind, label, target, created_at)
VALUES (:project_id, :id, :slug, :kind, :label, :target, :createdAtMs)
ON CONFLICT (project_id, thread_slug, label) DO UPDATE
SET kind = excluded.kind,
  target = excluded.target
RETURNING *
