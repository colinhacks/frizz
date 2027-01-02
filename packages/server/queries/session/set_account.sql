UPDATE session
SET account_id = :accountId,
  account_name = :accountName
WHERE project_id = :project_id AND slug = :slug
