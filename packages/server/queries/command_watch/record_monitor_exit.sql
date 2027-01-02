UPDATE command_watch
SET pid = NULL,
  pid_started_at = NULL,
  last_run_at = :lastRunAt,
  last_outcome = :lastOutcome,
  last_exit = :lastExit,
  last_output = :lastOutput
WHERE project_id = :project_id AND id = :id AND kind = 'monitor'
RETURNING 1 AS written
