import { useEffect, useMemo } from "react"
import { proxy, useSnapshot } from "valtio"
import type { ThreadView } from "@frizz/shared"
import { overlayEach, plainEntries } from "./steering.ts"

// OPTIMISTIC SNOOZE: a row swiped to Snooze on the phone leaves the Queue on the swipe, rather than when
// the server's board update arrives (2026-12-01). Done had this already (lib/optimisticArchive.ts) and
// Snooze did not, so a snoozed row slid shut, sat in the Queue for a beat with nothing changed, then
// vanished. The same shape as the archive overlay: assert the value the server will report itself
// (`snooze`), so every predicate that bands a thread (isSnoozed, sectionOf) moves the row into
// Snoozed by the same rule truth will use, and yield the moment the server says the same thing.

const snoozing = proxy({ until: {} as Record<string, { until: string; at: number }> })

/** How long the hint may outlive its evidence: the explicit rollback below normally clears it long before. */
export const SNOOZE_OPTIMISM_MS = 12_000

const expiries = new Map<string, ReturnType<typeof setTimeout>>()

export function markSnoozed(slug: string, until: string, nowMs = Date.now()): void {
  snoozing.until[slug] = { until, at: nowMs }
  const prior = expiries.get(slug)
  if (prior !== undefined) clearTimeout(prior)
  expiries.set(slug, setTimeout(() => {
    expiries.delete(slug)
    delete snoozing.until[slug]
  }, SNOOZE_OPTIMISM_MS))
}

/** The snooze failed, so the row goes back where it was. */
export function clearSnoozed(slug: string): void {
  const prior = expiries.get(slug)
  if (prior !== undefined) { clearTimeout(prior); expiries.delete(slug) }
  delete snoozing.until[slug]
}

/** Does the board carry the very snooze this stamp asked for? */
function reports(t: ThreadView, stamp: { until: string }): boolean {
  return t.snooze?.kind === "until" && t.snooze.until === stamp.until
}

export function optimisticallySnoozed(t: ThreadView, stamp: { until: string; at: number } | undefined, nowMs = Date.now()): ThreadView {
  if (!stamp || nowMs - stamp.at > SNOOZE_OPTIMISM_MS) return t
  // Server truth has landed: return BY IDENTITY so memoized rows skip the re-render.
  if (reports(t, stamp)) return t
  return { ...t, snooze: { kind: "until", until: stamp.until } }
}

/** The stamps whose snooze the board now reports itself: from here on the board is the truth, so a wake or an
 *  unsnooze that follows is never covered up by the stamp. */
export function echoedSnoozes(threads: readonly ThreadView[], stamps: Readonly<Record<string, { until: string }>>): string[] {
  const echoed: string[] = []
  for (const t of threads) if (stamps[t.id] && reports(t, stamps[t.id]!)) echoed.push(t.id)
  return echoed
}

export function useOptimisticallySnoozed(threads: readonly ThreadView[]): ThreadView[] {
  const until = useSnapshot(snoozing).until as Record<string, { until: string; at: number }>
  useEffect(() => {
    for (const slug of echoedSnoozes(threads, until)) clearSnoozed(slug)
  }, [threads, until])
  return useMemo(() => {
    const stamps = plainEntries(until)
    if (stamps.size === 0) return threads as ThreadView[]
    const nowMs = Date.now()
    return overlayEach(threads, (t) => optimisticallySnoozed(t, stamps.get(t.id), nowMs))
  }, [threads, until])
}
