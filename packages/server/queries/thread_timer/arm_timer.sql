INSERT INTO thread_timer (project_id, id, thread_slug, prompt, description, fire_at, state, created_at, settled_at)
VALUES (:project_id, :id, :slug, :prompt, :description, :fireAtMs, 'armed', :createdAtMs, NULL)
