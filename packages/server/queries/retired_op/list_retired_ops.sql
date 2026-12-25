SELECT op_id
FROM retired_op
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId
