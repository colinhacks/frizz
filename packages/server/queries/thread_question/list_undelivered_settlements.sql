-- Settled but not yet told to the worker. ANSWERED and DISMISSED, never WITHDRAWN: a withdrawal is the
-- worker's own act, so telling it about one would be reading its own move back to it.
--
-- ASKED order, not settled order — the same trap as in list_thread_questions_by_slug.sql. The
-- delivery composes the Answers card the human reads back, and the question cards rendered in asked
-- order; answering a card stamps ONE `settled_at` for the whole batch (router.answerQuestions) and
-- `qst_…` is random, so `ORDER BY settled_at, id` read a batch back SHUFFLED against the questions —
-- and against the board's in-flight copy of the same card, which composes from the asked-ordered
-- listThreadQuestions (2026-09-02).
SELECT *
FROM thread_question
WHERE project_id = :project_id AND state IN ('answered', 'dismissed') AND delivered = 0
ORDER BY asked_at, rowid
