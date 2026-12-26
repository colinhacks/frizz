INSERT INTO board_watch (
  project_id, id, thread_slug, board, settle_ms, state, created_at, expires_at, settled_at, cursor, events,
  all_boards, urgent_settle_ms, label
)
VALUES (
  :project_id, :id, :slug, :board, :settleMs, 'armed', :createdAtMs, :expiresAtMs, NULL, :cursor, :events,
  :allBoards, :urgentSettleMs, :label
)
RETURNING *
