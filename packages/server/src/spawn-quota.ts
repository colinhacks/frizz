import { setTimeout, clearTimeout } from "node:timers"
import { antigravityModelId, opencodeModelRef, type Backend, type ProviderQuota, type QuotaWindow } from "@frizz/shared"
import type { AccountHelper, ThreadAccount } from "./account-helper.ts"
import { claudeModelFromLimitName } from "./backend/thread-profiles.ts"
import { faultResetInstant, limitFaultIsStale, quotaWindowKeyFor, quotaWindowRecovered, scopedQuotaWindowRecovered } from "./backend/usage-limit.ts"
import type { LimitWallBook } from "./scheduler.ts"

// A refusal is for THIS launch only. Never put the parent on hold, spend a recovery attempt,
// or infer that a quota is empty just because it is below the scheduler's retry headroom.
export interface SpawnQuota {
  walls: LimitWallBook
  helper?: Pick<AccountHelper, "switchedSince">
  /** The signed-in account's reading, or a named account's (account-helper.ts). */
  read(backend: "claude" | "codex" | "antigravity", account?: ThreadAccount): Promise<ProviderQuota | undefined>
}

function recent(at: number | undefined, now: number, age = 120_000): boolean {
  return typeof at === "number" && at <= now && now - at < age
}

function reset(w: QuotaWindow): number | undefined {
  return w.resetsAt === undefined ? undefined : w.resetsAt * 1000
}

function full(w: QuotaWindow, now: number): boolean {
  return Number.isFinite(w.usedPercent) && w.usedPercent >= 100 && (w.resetsAt === undefined || w.resetsAt * 1000 > now)
}

function refused(scope: string, resetMs?: number): string {
  const retry = resetMs === undefined ? "Retry when capacity returns" : `Retry after ${new Date(resetMs).toISOString()}`
  return `${scope} quota exhausted. ${retry} or choose a target with available quota.`
}

async function check(deps: SpawnQuota, backend: Backend, model: string | undefined, clock: () => number, account: ThreadAccount | undefined) {
  if (backend === "acp") return
  const q = backend === "opencode" ? undefined : await deps.read(backend, account)
  const now = clock()
  const walls = deps.walls.faults().filter(({ backend: provider, fault, account: on }) => {
    // A wall is its own account's: one on a named account says nothing about the signed-in one, or the reverse.
    if (on?.id !== account?.id) return false
    if (backend !== provider || !(Date.parse(fault.at) <= now) || limitFaultIsStale(fault, now)) return false
    const until = faultResetInstant(fault)
    if (until !== undefined && until <= now) return false
    // A switch moved the signed-in account, never a named one.
    return provider === "opencode" || on !== undefined || !deps.helper?.switchedSince(provider, fault)
  })

  if (backend === "opencode") {
    // Go has no usage reader. Only carry a just-rejected request to that same explicit
    // subscription model, not to the default or a different provider serving the same model.
    const target = opencodeModelRef(model)
    if (target?.providerID !== "opencode-go") return
    for (const wall of walls) {
      const hit = opencodeModelRef(wall.model)
      const until = faultResetInstant(wall.fault)
      if (hit?.providerID === target.providerID && hit.id === target.id && until && recent(Date.parse(wall.fault.at), now)) {
        return refused("OpenCode Go", until)
      }
    }
    return
  }

  if (q?.status !== "ok") return
  if (backend === "codex") {
    const live = q.codexRecovery
    if (!live || !recent(live.observedAt, now, 60_000)) return
    if (live.blocked) return refused("Codex workspace or spending")
    if (live.ordinaryUsageAllowed === true || live.creditsAvailable !== false) return
    const spent = q.windows.filter((w) => full(w, now))
    const denied = live.ordinaryLimitReached || live.ordinaryUsageAllowed === false
    // Older app-servers give percentages but no permission bit. Require a matching
    // rejection as well. A rollout alone never carries codexRecovery.
    const hit = live.ordinaryUsageAllowed === undefined && model && walls.some((r) =>
      r.model === model && r.fault.codex && recent(Date.parse(r.fault.at), live.observedAt))
    if (!denied && !(hit && spent.length)) return
    if (!spent.length && q.windows.some((w) => w.usedPercent >= 100 && w.resetsAt !== undefined && w.resetsAt * 1000 <= now)) return
    const resets = spent.flatMap((w) => reset(w) ?? [])
    return refused("Codex", resets.length ? Math.max(...resets) : undefined)
  }

  const target = model && claudeModelFromLimitName(model.replace(/^claude-/i, ""))
  // When several windows bind, the first one to reset isn't enough to retry.
  let binding: { scope: string; until?: number } | undefined
  function include(scope: string, until?: number) {
    if (!binding || (until ?? 0) > (binding.until ?? 0)) binding = { scope, until }
  }
  for (const w of q.windows) {
    if (!recent(w.readAt ?? q.readAt, now, backend === "antigravity" ? 300_000 : 120_000) || !full(w, now)) continue
    if (backend === "antigravity") {
      // Antigravity gives the remaining fraction, not a rounded gauge. An explicit
      // empty model list means no known target, not all models.
      if (!w.models || w.models.includes(antigravityModelId(model) ?? "")) include("Antigravity", reset(w))
      continue
    }
    const scoped = w.key.startsWith("weekly-")
    if (scoped && (!target || claudeModelFromLimitName(w.key.slice("weekly-".length)) !== target)) continue
    if (!scoped && w.key !== "5h" && w.key !== "weekly") continue
    const hit = walls.find(({ fault }) => {
      const at = Date.parse(fault.at)
      if (w.rejected === false && (w.readAt ?? q.readAt ?? 0) >= at) return false
      if (scoped) {
        return fault.window === "model" && fault.model && claudeModelFromLimitName(fault.model) === target &&
          !scopedQuotaWindowRecovered([w], fault.model, at, now)
      }
      return quotaWindowKeyFor(fault.window) === w.key && !quotaWindowRecovered([w], fault.window, at, now)
    })
    // A rounded 100% can still take requests (including paid extra usage). An explicit
    // broker rejection or a standing account wall corroborates the gauge.
    if (w.rejected || hit) include(`Claude ${scoped ? target : w.key}`, reset(w) ?? (hit && faultResetInstant(hit.fault)))
  }
  if (binding) return refused(binding.scope, binding.until)
}

/** A missing reading, a broken cache or a server going away must never disable delegation. */
export async function spawnQuotaRefusal(deps: SpawnQuota | undefined, backend: Backend, model?: string, clock = Date.now, account?: ThreadAccount): Promise<string | undefined> {
  if (!deps) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      check(deps, backend, model, clock, account),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 750) }),
    ])
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
