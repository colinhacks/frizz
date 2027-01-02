-- Only a PROMPTLESS snooze expires here. One that carries a prompt still owes the thread a bump, and
-- the scheduler — not the board — clears it once that wake reaches a terminal state. Erasing it on
-- elapse (the board refreshes far more often than the waker ticks) would drop the follow-up entirely.
UPDATE session SET snoozed_until = NULL
WHERE project_id = :project_id AND snoozed_until IS NOT NULL AND snoozed_until <= :now AND snooze_prompt IS NULL
RETURNING 1 AS written
