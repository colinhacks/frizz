-- Stamps profile_set_at alongside model/effort: the OPERATOR's set-time. Both backends' setThreadProfile
-- paths write through here, and the stamp is what marks the pair as CHOSEN rather than observed — the
-- board reads it to keep the composer selector on the pick (resolveSessionProfile), and the observed
-- write-back reads it to stay off a row the operator has claimed 
-- (set_observed_profile_if_current.sql, which carries the account of what happened when it did not).
UPDATE session
SET model = :model,
  effort = :effort,
  profile_set_at = :profileSetAt
WHERE project_id = :project_id AND slug = :slug
