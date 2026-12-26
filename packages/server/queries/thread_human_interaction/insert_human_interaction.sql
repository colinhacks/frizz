INSERT INTO thread_human_interaction (project_id, id, thread_slug, kind, at)
VALUES (:project_id, :id, :slug, :kind, :at)
RETURNING id, thread_slug, kind, at
