INSERT INTO command_watch (project_id, id, thread_slug, command, every_ms, state, created_at, expires_at, settled_at,
                           runs, kind, description, events)
VALUES (:project_id, :id, :slug, :command, 0, 'armed', :createdAtMs, :expiresAtMs, NULL, 0, 'monitor', :description, 0)
RETURNING *
