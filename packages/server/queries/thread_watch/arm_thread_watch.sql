INSERT INTO thread_watch (project_id, id, thread_slug, kind, target, state, created_at, expires_at, settled_at)
VALUES (:project_id, :id, :slug, :kind, :target, 'armed', :createdAtMs, :expiresAtMs, NULL)
