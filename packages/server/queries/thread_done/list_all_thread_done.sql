-- The board's batched read. No ORDER BY to match: the table's primary key is (project_id,
-- thread_slug), so a slug selects at most one row and there is nothing for an order to decide.
SELECT thread_slug, body, done_at FROM thread_done WHERE project_id = :project_id
