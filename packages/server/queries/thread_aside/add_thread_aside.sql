INSERT INTO thread_aside (project_id, id, thread_slug, question, status, asked_at)
VALUES (:project_id, :id, :slug, :question, 'waiting', :askedAtMs)
