-- ORDER BY slug: a stated order, so storage.ts's cache, patched row by row, is the same sequence a fresh
-- read returns. Without it the order was the planner's — `session_snoozed_until_idx` on a populated
-- table, so a snooze reordered the registry — which nothing may depend on (the board's client
-- re-sorts every render) but which no incremental cache could reproduce. The primary key's index
-- serves both the predicate and this order, so it costs no sort.
SELECT * FROM session WHERE project_id = :project_id ORDER BY slug
