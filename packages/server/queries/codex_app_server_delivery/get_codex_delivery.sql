SELECT turn_id, mode
FROM codex_app_server_delivery
WHERE project_id = :project_id AND delivery_id = :deliveryId
