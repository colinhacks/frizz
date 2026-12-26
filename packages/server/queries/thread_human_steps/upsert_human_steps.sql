INSERT INTO thread_human_steps (project_id, thread_slug, at, steps)
VALUES (:project_id, :slug, :atMs, :steps)
ON CONFLICT (project_id, thread_slug) DO UPDATE SET at = excluded.at, steps = excluded.steps
