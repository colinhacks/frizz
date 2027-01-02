INSERT INTO pr_watch (
  project_id, id, thread_slug, kind, owner, repo, number, state, created_at, settled_at, cursor, expires_at,
  run_sha, run_workflow, run_node_id
)
VALUES (
  :project_id, :id, :slug, :kind, :owner, :repo, :number, 'armed', :createdAtMs, NULL, :cursor,
  :expiresAtMs, :runSha, :runWorkflow, :runNodeId
)
