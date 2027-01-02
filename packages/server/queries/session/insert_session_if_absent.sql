INSERT INTO session (
  project_id, slug, session_id, thread_name, spawned_at, last_read_at, unread, exited, archived, rested_at,
  title_auto, title_locked, title, transcript_id, state, snoozed_until, snooze_prompt,
  meta, seen_at, backend, agent_session_id,
  model, effort, profile_pending_model, profile_pending_effort, profile_revision, profile_handoff,
  permission_mode, permission_pending, control_error,
  runtime_generation, runtime_control, runtime_control_revision
)
VALUES (
  :project_id, :slug, :session_id, :thread_name, :spawned_at, :last_read_at, :unread, :exited, :archived,
  :rested_at, :title_auto, :title_locked, :title, :transcript_id, :state, :snoozed_until, :snooze_prompt,
  :meta, :seen_at,
  :backend, :agent_session_id, :model, :effort, :profile_pending_model,
  :profile_pending_effort, :profile_revision, :profile_handoff, :permission_mode, :permission_pending,
  :control_error, :runtime_generation, :runtime_control,
  :runtime_control_revision
)
ON CONFLICT(project_id, slug) DO NOTHING
RETURNING 1 AS written
