SELECT handle, spec, carried_handle, carried_spec
FROM thread_question
WHERE project_id = :project_id AND thread_slug = :to
