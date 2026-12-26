UPDATE command_watch SET events = events + 1, last_event_at = :lastEventAt, last_event = :lastEvent
WHERE project_id = :project_id AND id = :id AND state = 'armed' AND kind = 'monitor'
RETURNING events
