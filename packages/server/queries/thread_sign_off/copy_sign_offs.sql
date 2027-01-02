INSERT OR IGNORE INTO thread_sign_off (project_id, thread_slug, rev, at, note, text)
SELECT project_id, :to, rev, at, note, text FROM thread_sign_off
WHERE project_id = :project_id AND thread_slug = :from AND at <= :untilMs
