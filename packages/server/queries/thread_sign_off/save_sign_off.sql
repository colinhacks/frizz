INSERT INTO thread_sign_off (project_id, thread_slug, rev, at, note, text)
VALUES (
  :project_id, :slug,
  1 + COALESCE((SELECT MAX(rev) FROM thread_sign_off WHERE project_id = :project_id AND thread_slug = :slug), 0),
  :atMs, :note, :text
)
RETURNING rev
