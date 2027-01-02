-- Stamps permission_set_at alongside the mode: this is the OPERATOR's set-time, which the board uses
-- to outrank an older observed telemetry reading (see resolveSessionPermission). The tailer's
-- observed write-back uses set_observed_permission_if_current.sql and deliberately does NOT touch it.
UPDATE session
SET permission_mode = :permissionMode,
  permission_set_at = :permissionSetAt
WHERE project_id = :project_id AND slug = :slug
