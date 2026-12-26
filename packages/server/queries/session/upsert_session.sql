INSERT INTO session (
  project_id, slug, session_id, thread_name, spawned_at, last_read_at, unread, exited, title_auto,
  title_locked, title, state, snoozed_until, snooze_prompt, indefinite_snooze_at, indefinite_snooze_crashed,
  undated_snooze_by_agent, meta, seen_at, transcript_id, model, effort, profile_pending_model,
  profile_pending_effort, profile_revision, profile_handoff, permission_mode, permission_pending,
  control_error, runtime_generation, runtime_control, runtime_control_revision
)
VALUES (
  :project_id, :slug, :session_id, :thread_name, :spawned_at, :last_read_at, :unread, :exited, :title_auto,
  :title_locked, :title, :state, :snoozed_until, :snooze_prompt, :indefinite_snooze_at,
  :indefinite_snooze_crashed, :undated_snooze_by_agent, :meta, :seen_at, :transcript_id, :model, :effort,
  :profile_pending_model, :profile_pending_effort, :profile_revision, :profile_handoff, :permission_mode,
  :permission_pending, :control_error, :runtime_generation, :runtime_control, :runtime_control_revision
)
ON CONFLICT(project_id, slug) DO UPDATE SET
  session_id = excluded.session_id,
  thread_name  = excluded.thread_name,
  spawned_at = excluded.spawned_at,
  last_read_at = excluded.last_read_at,
  unread = excluded.unread,
  exited = excluded.exited,
  title_auto = excluded.title_auto,
  title_locked = excluded.title_locked,
  title = excluded.title,
  -- This statement REPLACES the title text, so the provenance of the old one cannot survive it: a
  -- re-dispatch over a slug whose worker had already named itself would otherwise keep reading as
  -- agent-written while displaying the fresh dispatch chop. The next title signal sets it again.
  title_agent = 0,
  snoozed_until = excluded.snoozed_until,
  -- Always moves WITH the instant: a spread row carries both, a re-dispatch clears both. An armed
  -- prompt outliving its deadline would be a wake nothing can ever fire.
  snooze_prompt = excluded.snooze_prompt,
  indefinite_snooze_at = excluded.indefinite_snooze_at,
  indefinite_snooze_crashed = excluded.indefinite_snooze_crashed,
  undated_snooze_by_agent = excluded.undated_snooze_by_agent,
  model = excluded.model,
  effort = excluded.effort,
  profile_pending_model = excluded.profile_pending_model,
  profile_pending_effort = excluded.profile_pending_effort,
  profile_revision = excluded.profile_revision,
  profile_handoff = excluded.profile_handoff,
  permission_mode = excluded.permission_mode,
  permission_pending = excluded.permission_pending,
  control_error = excluded.control_error,
  runtime_generation = CASE
    WHEN session.session_id = excluded.session_id THEN MAX(session.runtime_generation, excluded.runtime_generation)
    ELSE excluded.runtime_generation
  END,
  runtime_control = excluded.runtime_control,
  runtime_control_revision = excluded.runtime_control_revision,
  -- A re-dispatch/adopt carries a FRESH session_id, so the old discovered path is stale → adopt the
  -- incoming value (NULL for a fresh spawn); a resume spreads the existing row, preserving its cache.
  transcript_id = excluded.transcript_id,
  archived = 0,
  state = 'open'
