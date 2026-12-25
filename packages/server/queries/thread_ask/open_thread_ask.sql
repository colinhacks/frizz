-- QUESTIONS BETWEEN THREADS (ThreadAskRow). A row belongs to the project of the thread ASKED; the asker's
-- reads and its takeover go by `from_project`, which is this project's id seen from the other end.
INSERT INTO thread_ask (id, project_id, thread_slug, from_project, from_slug, from_title, to_title, question, asked_at, held_since)
VALUES (
  :id, :project_id, :slug, :fromProject, :fromSlug, :fromTitle, :toTitle, :question, :askedAtMs, :askedAtMs
)
