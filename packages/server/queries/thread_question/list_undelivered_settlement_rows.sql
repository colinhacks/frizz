SELECT id, spec, handle, carried_handle, carried_spec, state, answer, settled_at
FROM thread_question
WHERE project_id = :project_id AND thread_slug = :from AND state IN ('answered', 'dismissed') AND delivered = 0
ORDER BY asked_at, rowid
