SELECT s.thread_slug, s.rev, s.at, s.note, s.text FROM thread_sign_off s
JOIN (SELECT thread_slug, MAX(rev) AS rev FROM thread_sign_off WHERE project_id = :project_id GROUP BY thread_slug) n
  ON n.thread_slug = s.thread_slug AND n.rev = s.rev
WHERE s.project_id = :project_id
