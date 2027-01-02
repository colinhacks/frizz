UPDATE session
SET agent_session_id = :agentSessionId
WHERE project_id = :project_id AND slug = :slug
