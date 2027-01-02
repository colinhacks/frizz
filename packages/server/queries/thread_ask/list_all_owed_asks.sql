SELECT * FROM thread_ask WHERE project_id = :project_id AND state = 'open' ORDER BY asked_at, rowid
