INSERT INTO thread_steer (project_id, thread_slug, to_project, to_slug, sent_at, replied_at)
VALUES (:project_id, :slug, :toProject, :toSlug, :sentAtMs, NULL)
ON CONFLICT (project_id, thread_slug, to_project, to_slug) DO UPDATE
SET sent_at = excluded.sent_at,
  replied_at = NULL
