-- The board's batched read. UNFILTERED by state, unlike list_undelivered_settlements.sql: the board takes
-- both halves off one list — the open questions the card asks, and the just-answered ones still on
-- their way to the worker — so this is the whole-project twin of list_thread_questions_by_slug.sql, right
-- down to the rowid tiebreak that keeps one ask's questions in the order the worker wrote them.
SELECT * FROM thread_question WHERE project_id = :project_id ORDER BY asked_at, rowid
