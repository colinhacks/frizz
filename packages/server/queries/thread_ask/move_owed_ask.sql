-- A takeover stamps what it moves as held from NOW: a question older than its thread's row reads as that
-- thread being gone (thread-asks.ts threadAskEnd), and the thread taking over can be the younger one.
UPDATE thread_ask
SET thread_slug = :to,
  held_since = :atMs,
  reminders = 0,
  reminded_rest = NULL,
  deferred_at = NULL
WHERE project_id = :project_id AND id = :id AND state = 'open'
