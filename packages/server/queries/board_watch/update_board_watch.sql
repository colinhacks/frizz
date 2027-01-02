UPDATE board_watch
SET settle_ms = :settleMs,
  expires_at = :expiresAtMs,
  cursor = :cursor,
  events = :events,
  urgent_settle_ms = :urgentSettleMs,
  label = :label
WHERE project_id = :project_id AND id = :id AND state = 'armed'
RETURNING 1 AS written
