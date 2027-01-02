SELECT thread_slug, subagent_id, delivery_id, message, sent_at
FROM subagent_steer
WHERE project_id = :project_id AND thread_slug = :slug AND subagent_id = :subAgentId
ORDER BY sent_at, rowid
