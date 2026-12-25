-- IDEMPOTENT PER ANCHOR, like count_nudge.sql, and the anchor is the REST being corrected
-- (2026-10-13). It incremented unconditionally while each correction passed its own delivery id, so a
-- rest with two things wrong spent two of the three bumps (scheduler parkCapSpent).
UPDATE session SET park_bumps = park_bumps + 1, park_bump_anchor = :anchor::nullable(text)
WHERE project_id = :project_id AND slug = :slug AND park_bump_anchor IS NOT :anchor::nullable(text)
