-- The caller is left out of its own move: were it the source's child, the move would make it its own
-- parent. Its own parent is cleared only when the move would close a loop (storage.ts takeOverThreadTxn); any
-- other stays.
UPDATE session
SET parent_slug = :to
WHERE project_id = :project_id AND parent_slug = :from AND slug != :to
