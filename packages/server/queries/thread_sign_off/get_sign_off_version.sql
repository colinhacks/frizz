SELECT thread_slug, rev, at, note, text FROM thread_sign_off
WHERE project_id = :project_id AND thread_slug = :slug AND rev = :rev
