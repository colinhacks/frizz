INSERT INTO codex_app_server_session (
  project_id, frizz_session_id, thread_slug, codex_thread_id, codex_session_id,
  session_epoch, capability_revision, connection_epoch, current_turn_id,
  cwd, ephemeral, state, created_at, updated_at, sandbox, intended_sandbox
) VALUES (
  :project_id, :sessionId, :threadSlug, :codexThreadId, :codexSessionId, 1, :capabilityRevision,
  :connectionEpoch, NULL, :cwd, :ephemeral, 'active', :at, :at, :sandbox, :intendedSandbox
)
