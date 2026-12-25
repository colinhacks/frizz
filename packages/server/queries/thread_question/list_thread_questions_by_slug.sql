-- TIEBREAK ON ROWID, NOT ID. Every question of one `ask` call shares its `asked_at` — the router stamps
-- one `now` for the batch — and `qst_…` is random, so ordering by id read a batch back SHUFFLED: the
-- worker's own first/second was lost, on the card stack and in the `activity` readout alike. rowid is
-- insertion order, which is the order the worker wrote them (2026-08-28).
SELECT *
FROM thread_question
WHERE project_id = :project_id AND thread_slug = :slug
ORDER BY asked_at, rowid
