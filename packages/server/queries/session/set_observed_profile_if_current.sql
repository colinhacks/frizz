-- ON A CLAUDE ROW THE WRITE-BACK ONLY EVER FILLS IN A PROFILE NOBODY CHOSE — it must never overwrite
-- one the operator did choose, which is what the `profile_set_at IS NULL OR backend = 'codex'` clause
-- fences. (`backend = 'codex'` is false for a NULL backend, so a migrated row is treated as claude —
-- the same `row.backend ?? "claude"` convention every other reader uses.)
--
-- THE ASYMMETRY IS THE WHOLE POINT, and it is about WHEN each backend can honour a pick. Codex takes
-- model/effort per turn, so the very next turn runs on the new pair and the turn_context it writes is
-- a true reading of the operator's choice having landed — observed authority is meaningful there, and
-- the convergence it buys is deliberate (see resolveSessionProfile's tests). Claude fixes them at FORK
-- time: the SDK takes them at query start, so setThreadProfile persists the intent and a live daemon
-- goes on running what it was forked with (router.ts, and the bridge's `held ?? attach`). Every record
-- that daemon writes carries the OLD model and is therefore a reading of a session that STRUCTURALLY
-- cannot have honoured the pick — converging on it overwrites an instruction with a stale fact.
--
-- Which is what it did, silently, until 2026-09-03: `opus` set on a live thread at 22:36:28 was back
-- to `fable` before 22:40 (`profile_revision` 0 → 1), and the composer's selector reads the same row,
-- so the pick simply vanished with nothing said. The identical write to the same thread once it had
-- stopped emitting held indefinitely — which is the tell that the guard cannot be a timestamp test.
-- "Skip while the pick is newer than the observation" lapses on the very next record a mid-turn thread
-- writes, and the clobber lands anyway.
--
-- COST, stated because it is real: on a claude row whose profile was set by hand, a model change frizz
-- never made and cannot see — a worker's own `/model`, a provider substituting silently — is no longer
-- learned back. The scheduler's model-scoped fallback is unaffected: it goes through setProfile
-- (evalLimits), which re-stamps the target rather than needing to be observed.
UPDATE session
SET model = :model::nullable(text),
  effort = :effort::nullable(text),
  profile_revision = profile_revision + 1
WHERE project_id = :project_id AND slug = :slug AND session_id = :sessionId AND runtime_generation = :runtimeGeneration
  AND runtime_control IS NULL AND profile_pending_model IS NULL AND profile_pending_effort IS NULL
  AND (profile_set_at IS NULL OR backend = 'codex')
  AND (model IS NOT :model::nullable(text) OR effort IS NOT :effort::nullable(text))
RETURNING 1 AS written
