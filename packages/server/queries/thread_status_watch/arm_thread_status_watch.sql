INSERT INTO thread_status_watch (
  project_id, id, thread_slug, target_project, target_slug, events, settle_ms, once, state, created_at,
  expires_at, settled_at, cursor
)
VALUES (
  :project_id, :id, :slug, :targetProject, :targetSlug, :events, :settleMs, :once, 'armed', :createdAtMs,
  :expiresAtMs, NULL, :cursor
)
RETURNING *
