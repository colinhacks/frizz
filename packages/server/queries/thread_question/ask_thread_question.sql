INSERT INTO thread_question (project_id, id, thread_slug, spec, state, answer, delivered, handle, asked_at, settled_at)
VALUES (:project_id, :id, :slug, :spec, 'open', NULL, 0, :handle, :askedAtMs, NULL)
