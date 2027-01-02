UPDATE command_watch
SET runs = runs + 1,
  last_run_at = :lastRunAt,
  last_outcome = :lastOutcome,
  last_exit = :lastExit,
  last_output = :lastOutput
WHERE project_id = :project_id AND id = :id AND state = 'armed'
RETURNING 1 AS written
