INSERT OR IGNORE INTO subagent_steer (
  project_id, thread_slug, subagent_id, delivery_id, message, sent_at
) VALUES (:project_id, :slug, :subAgentId, :deliveryId, :message, :sentAtMs)
