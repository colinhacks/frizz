-- The board's batched read of the same rows: every armed timer this project holds, in the SAME
-- `fire_at, id` order the per-slug statement uses, so grouping it by slug reproduces that
-- statement's answer for every thread at once. Distinct from list_due_timers.sql, which
-- is the scheduler's and carries a deadline predicate this one must not.
SELECT * FROM thread_timer WHERE project_id = :project_id AND state = 'armed' ORDER BY fire_at, id
