import { queryOptions, useQuery, type QueryClient, type UseQueryResult } from "@tanstack/react-query"
import { FRIZZ_SUPERVISOR_STATUS_WAKE_EVENT, getFrizzSupervisorStatus, isPreparingUpdate, type FrizzSupervisorStatus, type StampedSupervisorStatus } from "./restart.ts"
import { isLoopbackUrl } from "../lib/mobileThread.ts"
import { store } from "../store.ts"

// ── ONE reader of /_frizz/control/status, for every consumer ───────────────────────────────────────────
// Three call sites used to ask the supervisor the same question on three private schedules: App's
// hand-rolled control-plane loop, the Restart Frizz button's mount probe, and the dev-build probe behind
// the worker-restart verb. Measured on the maintainer's board (2026-09-04) they fired at t+58ms, t+61ms
// and t+63ms of ONE navigation — three of the ~11 RPCs starting within 5ms of each other, into a browser
// HTTP/1.1 pool of six, in the burst that left a threadTranscript reporting `stall: 1978ms` before it was
// ever put on the wire.
//
// Each wanted the answer for its own reason, so none of them could simply be deleted; they share the
// query instead. react-query folds concurrent observers of one key into a single in-flight request, and
// re-arms every observer's refetch timer from the same update — so the poll stays ONE request per
// cadence however many surfaces read it, and a fourth caller costs nothing.
//
// Cadence is the union of what the old callers wanted: gentle at rest, prompt across a handoff (the
// window where the overlay is up and the operator is watching), plus the wake event that any accepted
// control action dispatches.
const AT_REST_MS = 8_000
const HANDOFF_MS = 500
// An update downloading ahead of its restart can take many minutes on a slow connection. Once a second
// keeps the button's ring and byte count moving without a request every 500ms for all of it.
const PREPARING_MS = 1_000

export const SUPERVISOR_STATUS_KEY = ["supervisorStatus"] as const

/**
 * Fast while a transition is in flight — server-confirmed, OR optimistically raised by the button that
 * asked for it, which is the window where the supervisor has not yet answered but the overlay is up.
 *
 * `overlay` is the page still showing a restart. No answer at all under it is the launcher handing over
 * to its successor, which is the middle of the handoff, not rest: until 2026-12-02 that silence fell back
 * to the resting 8s, so the new launcher's checklist went unseen and the board opened up to 8s after the
 * new server answered.
 */
export function supervisorPollMs(state: FrizzSupervisorStatus["state"] | undefined, restartPending: boolean, preparing = false, overlay = false): number {
  if (state === "restarting" || (state === undefined && overlay)) return HANDOFF_MS
  if (preparing) return PREPARING_MS
  return restartPending ? HANDOFF_MS : AT_REST_MS
}

function pollMs(data: FrizzSupervisorStatus | null | undefined): number {
  return supervisorPollMs(data?.state, store.controlPlaneRestartAttempt !== null, isPreparingUpdate(data), store.controlPlaneState === "restarting")
}

export const supervisorStatusQueryOptions = queryOptions({
  queryKey: SUPERVISOR_STATUS_KEY,
  // Every answer is stamped with the instant its request STARTED (pullfrog on #35, 2026-09-11): an
  // answer is not a point in time, and PageFrame's optimistic-restart guard has to tell a poll that was
  // already in flight when the operator clicked from one that can actually speak for the accepted
  // transition. The stamp is client-side only — never on the wire — and it also means no two answers
  // are structurally equal, so react-query hands PageFrame a fresh object per poll.
  queryFn: async (): Promise<StampedSupervisorStatus | null> => {
    const requestedAt = Date.now()
    const status = await getFrizzSupervisorStatus()
    return status ? { ...status, requestedAt } : null
  },
  // `null` is a legitimate ANSWER here, never an error: getFrizzSupervisorStatus folds an unreachable
  // supervisor, a non-protocol reply and the SPA HTML fallback all into it and never rejects. So there is
  // nothing to retry, and — unlike the module-level promise this replaces — nothing caches that window
  // for the life of the page either. The next poll is the retry, which is how a dev-only verb reappears
  // once a supervisor that was mid-restart at page load comes back.
  refetchInterval: (query) => pollMs(query.state.data),
  // Freshness tracks the poll's own period, which is what makes sharing the key actually share the READ.
  // Without it, react-query treats the entry as stale the instant it lands, so every observer arriving
  // LATER than the last answer refetches on mount — and the dev-build verb's observer is a thread-footer
  // one, one per queue card. That rebuilds the same fan-out one mount at a time. A mount inside the
  // period has nothing to add: the poll is already asking on schedule.
  staleTime: (query) => pollMs(query.state.data),
})

export function useSupervisorStatus(): UseQueryResult<StampedSupervisorStatus | null> {
  return useQuery(supervisorStatusQueryOptions)
}

const ANY_HOST = "the computer running Frizz"

/**
 * What this page offers, given what its session may do. A session the owner limited to reading the board and
 * picking listed options gets the machine's name here, for the copy that sends it back there, and everything
 * else gets null: the machine's own tab, and a remote session with full control. Server remote-gate.ts is the
 * rule, and this only stops offering what it refuses. isRemoteSession is the question of being remote at all.
 *
 * A supervisor from before the choice sends no `remoteAccess`. Unset is full control, there and on the server.
 *
 * `location` is the page's own address, and is absent when a component renders outside a browser.
 */
export function readAndAnswerHost(status: FrizzSupervisorStatus | null | undefined, href: string | undefined): string | null {
  // Before the first answer, a page on a public name holds back: mounting the composer for those few
  // milliseconds on a limited session would ask for what the server refuses, and each refusal is a line in
  // its audit trail. ReadAndAnswerNote stays blank meanwhile, so a full-control session reads nothing untrue.
  if (status === undefined) return href === undefined || isLoopbackUrl(href) ? null : ANY_HOST
  return status?.remoteAccess === "read-and-answer" ? status.remoteHost ?? ANY_HOST : null
}

const pageHref = () => (typeof location === "undefined" ? undefined : location.href)
const selectReadAndAnswerHost = (status: StampedSupervisorStatus | null) => readAndAnswerHost(status, pageHref())

// Selected, so a caller re-renders when the limit changes and not on every poll: each answer is stamped, so no
// two are equal. Every sidebar row that lists sub-agents asks this (useChildOpDismisser).
export function useReadAndAnswerHost(): string | null {
  const { data } = useQuery({ ...supervisorStatusQueryOptions, select: selectReadAndAnswerHost })
  return data === undefined ? readAndAnswerHost(undefined, pageHref()) : data
}

let wakeClient: QueryClient | null = null

/**
 * Register the ONE wake listener, from main alongside the other init calls. Deliberately not per
 * consumer: `refetchQueries` cancels an in-flight read and starts another, so three listeners would turn
 * one accepted control action into three requests — the very fan-out this module exists to remove.
 */
export function initSupervisorStatus(queryClient: QueryClient): void {
  if (wakeClient) return
  wakeClient = queryClient
  window.addEventListener(FRIZZ_SUPERVISOR_STATUS_WAKE_EVENT, () => {
    void queryClient.refetchQueries({ queryKey: SUPERVISOR_STATUS_KEY, exact: true })
  })
}
