SELECT COUNT(*) AS count FROM interaction_journal
WHERE project_id = :project_id AND thread_slug = :threadSlug AND session_id = :sessionId AND lifecycle = 'pending'
