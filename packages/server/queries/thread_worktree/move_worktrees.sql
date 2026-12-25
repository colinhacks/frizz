-- OR IGNORE, then the leftovers dropped: a checkout (or a link label) the caller already registered keeps
-- the caller's own row.
UPDATE OR IGNORE thread_worktree
SET thread_slug = :to
WHERE project_id = :project_id AND thread_slug = :from
