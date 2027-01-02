INSERT INTO command_watch (project_id, id, thread_slug, command, description, every_ms, state, created_at, expires_at, settled_at,
                           runs, last_run_at, last_outcome, last_exit, last_output)
VALUES (:project_id, :id, :slug, :command, :description, :everyMs, 'armed', :createdAtMs, :expiresAtMs, NULL,
        :runs, :lastRunAt, :lastOutcome, :lastExit, :lastOutput)
RETURNING *
