UPDATE session SET
  parent_changes = json_insert(
    CASE WHEN json_valid(parent_changes) THEN parent_changes ELSE '[]' END,
    '$[#]', json_object('at', :at::text, 'from', parent_slug)
  ),
  parent_slug = :parentSlug::nullable(text),
  -- What the last parent was told, the next one has not been.
  child_reported_at = NULL,
  child_handoff_at = NULL
WHERE project_id = :project_id AND slug = :slug AND parent_slug IS NOT :parentSlug::nullable(text)
