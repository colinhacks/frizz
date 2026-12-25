-- IDEMPOTENT PER ANCHOR, which is what `settleSignoffNudge` has always claimed ("a retry of the same
-- delivery cannot count twice while a genuinely new fenceless rest does") and what the statement did
-- not do — it incremented unconditionally. That gap was harmless only while exactly one call site
-- counted; a nudge is now counted when it is SENT, and the confirm path that runs later for the same
-- item would otherwise count it a second time. `IS NOT` rather than `<>` so a NULL anchor (a fresh row,
-- or one just cleared by `resetSignoffNudges`) still counts.
UPDATE session
SET signoff_nudges = signoff_nudges + 1,
  signoff_nudge_anchor = :anchor::nullable(text)
WHERE project_id = :project_id AND slug = :slug AND signoff_nudge_anchor IS NOT :anchor::nullable(text)
