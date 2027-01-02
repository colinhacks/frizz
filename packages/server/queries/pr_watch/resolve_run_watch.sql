UPDATE pr_watch
SET number = :runId,
  run_node_id = :nodeId
WHERE project_id = :project_id AND id = :id AND state = 'armed' AND kind = 'run'
RETURNING 1 AS written
