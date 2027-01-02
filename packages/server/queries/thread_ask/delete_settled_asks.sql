-- A forgotten thread's OPEN questions stay for the scheduler, which tells whoever is waiting before it
-- settles them (evalAskSettlements); only the settled ones go with the row. The slug can be taken again
-- meanwhile, so the scheduler reads a question older than its thread's row as that thread being gone.
DELETE FROM thread_ask
WHERE project_id = :project_id AND thread_slug = :threadSlug AND state != 'open'
