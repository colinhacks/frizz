SELECT * FROM interaction_journal
WHERE project_id = :project_id AND thread_slug = :threadSlug AND session_id = :sessionId AND lifecycle = 'pending'
ORDER BY created_at ASC, id ASC LIMIT :limit
