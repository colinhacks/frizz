UPDATE codex_app_server_meta
SET connection_epoch = :connectionEpoch,
  capability_revision = :capabilityRevision,
  protocol_fingerprint = :protocolFingerprint,
  daemon_generation = :daemonGeneration
WHERE project_id = :project_id
