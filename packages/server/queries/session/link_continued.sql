UPDATE session
SET continued_from_slug = :from,
  continued_at = :at,
  continued_moves = :continuedMoves
WHERE project_id = :project_id AND slug = :to
