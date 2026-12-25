UPDATE thread_status_watch
SET events = :events,
  settle_ms = :settleMs,
  once = :once,
  expires_at = :expiresAtMs,
  cursor = :cursor
WHERE project_id = :project_id AND id = :id AND state = 'armed'
RETURNING 1 AS written
