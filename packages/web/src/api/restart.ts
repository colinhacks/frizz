import { BOOT_STATUS_TIMEOUT_MS, type BootView } from "@frizz/shared"
import { evictExpiredRemoteSession } from "./signOut.ts"

export interface RestartFrizzResult {
  protocol: 1
  state: "ready" | "restarting" | "failed"
  message?: string
  /** On a refused update: there was nothing to install, so nothing went wrong (restart-supervisor.ts alreadyCurrent). */
  current?: true
}

/**
 * The launcher refused an update because the running Frizz is already the newest. A tab can offer an
 * update that is gone by the click (frizz-dev's checkout moving under an agent's merge, a stale registry
 * probe), and that answer is "up to date", not a failure card over a healthy Frizz.
 */
export class FrizzAlreadyCurrent extends Error {
  override name = "FrizzAlreadyCurrent"
}

export interface FrizzSupervisorStatus {
  protocol: 1
  state: "ready" | "restarting" | "failed"
  message?: string
  artifactDigest?: string
  /** Only frizz-dev's durable supervisor can safely build and promote a replacement artifact. */
  updateRestart?: boolean
  /**
   * Is a newer artifact actually available? Sent by a launcher that can answer it: the registry
   * launcher, which knows its own version and the registry's latest, and frizz-dev, which compares the
   * checkout's source fingerprint with the running build's (src/source-update.ts) and is false only
   * once a reading proves the two match. ABSENT means "cannot tell — assume yes", which is what an
   * older launcher sends.
   */
  updateAvailable?: boolean
  /**
   * The RUNNING application-server version. It changes after a child-only update. frizz-dev names its
   * build by short commit, `-dirty` for uncommitted edits. Absence on old monolithic supervisors keeps
   * their versionless UI unchanged.
   */
  version?: string
  /** The stable launcher package version, displayed as a diagnostic only when the launcher sends it. */
  launcherVersion?: string
  /** The launcher's upload routes take a file's own bytes, not only base64 JSON (lib/attachmentUpload.ts takesBinaryUploads). */
  attachBinary?: boolean
  /**
   * The target application-server version behind `updateAvailable`, once the launcher has actually
   * observed one. Absent while the registry has not answered, so the popover only ever names a version
   * it can deliver. On frizz-dev it is the checkout's commit label, and never the same string as
   * `version` while an update is offered.
   */
  updateVersion?: string
  /**
   * A version this launcher installed and then went back from, because it kept stopping in the
   * minutes after the update. The launcher does not offer it again, so `updateAvailable` is false
   * while it is the newest: this is what lets the page say why instead of "nothing newer to install".
   * Sent only once that has happened.
   */
  rejectedUpdate?: string
  /**
   * A newer version of the launcher (the `npx frizz` command, `launcherVersion` above) that npm has.
   * No button can install it: a running launcher is replaced only by stopping Frizz and starting it
   * again, which is what the popover says. Sent only when the launcher has seen one.
   */
  launcherUpdate?: string
  /**
   * The launcher runs from a global install (`npm i -g frizz`), where `npx frizz` does not replace the
   * `frizz` bin: the popover says to reinstall it instead. Sent only when true.
   */
  launcherGlobalInstall?: boolean
  /**
   * An UPDATE's prepare phase — frizz-dev's source build, the registry launcher's npm install — during
   * which the supervisor deliberately keeps reporting "ready" (the old child is untouched and serving)
   * and stamps it so. Additive and absent otherwise. The client reads nothing off it today: a "ready"
   * answered after an accepted update is held whether or not it carries the stamp (see
   * nextControlPlane), and this field exists here so a test can spell the real answer.
   */
  preparing?: boolean
  /**
   * What a restart, an update or an update's download is doing, as the launcher derives it
   * (server/src/boot-view.ts): a title, a checklist of steps with byte counts and time left, and
   * whether "Open Frizz now" is offered. Sent beside "restarting" while a server boots, and beside a
   * `preparing` "ready" (kind "prepare") while an update downloads ahead of its restart. Absent from a
   * launcher older than 2026-11-15, which the overlay and the button still handle as they always did.
   */
  progress?: BootView
  /**
   * This launcher reports an update's prepare phase as `progress`, so the board keeps serving through it
   * rather than raising the restart overlay at the click. Sent only when true; frizz-dev's source build
   * reports no progress and keeps the overlay.
   */
  prepareProgress?: boolean
  /**
   * Is this Frizz a DEVELOPMENT build — launched from a source checkout by `frizz-dev` or `pnpm dev`,
   * rather than the published `frizz` bin? Sent only when true, so absent means "no".
   *
   * The client cannot answer this itself. `import.meta.env.DEV` is a Vite COMPILE-TIME constant, true
   * only under `vite dev` middleware — and frizz-dev's ordinary route builds an immutable artifact and
   * serves the Vite PRODUCTION bundle, where it is statically `false`. Gating a dev-only affordance on
   * it therefore eliminated that affordance from the build the maintainer runs all day. Only the
   * launcher knows, so it says so here.
   */
  dev?: boolean
  /**
   * Did THIS page reach Frizz through the public origin, holding a live session? Sent only when true.
   * A fact about the request, not the board: the operator's own loopback tab never gets it, and the
   * page cannot work it out for itself because the session cookie is HttpOnly. It is what shows the
   * "Sign out this device" row (see api/signOut.ts).
   */
  remoteSession?: boolean
  /**
   * The launcher looks for a newer version on request (POST /_frizz/control/check-update), which is what
   * "Check for updates" calls. Sent only when true.
   */
  checkUpdate?: boolean
  /** When the launcher last finished looking for a newer version (epoch ms). Absent until it has. */
  updateCheckedAt?: number
  /** How a remote visitor names the machine Frizz runs on, for the copy that sends them back to it. */
  remoteHost?: string
  /** What this session may do, sent beside `remoteSession`. Absent means full control: useReadAndAnswerHost. */
  remoteAccess?: "full" | "read-and-answer"
}

/** Wakes the app-level status monitor immediately after a control action is accepted. */
export const FRIZZ_SUPERVISOR_STATUS_WAKE_EVENT = "frizz:supervisor-status-wake"

// ── What the clicking tab remembers across an update (per tab: sessionStorage) ────────────────────────
// The button arms both when the supervisor ACCEPTS an update-restart; PageFrame consumes both when a later
// poll settles it. The destination is the route to reload onto once the successor is ready. The
// version is what "failed" is measured against (finding 11, audit 2026-09-11): a "failed" that still
// names the version we clicked on means the OLD launcher gave up and kept serving; one that names a
// NEWER version means the successor came up and then could not start its board — and the previous
// version is gone, so the copy that says it kept running would be a lie.
export const RELOAD_AFTER_UPDATE_RESTART = "frizz:reload-after-update-restart"
export const UPDATE_RESTART_FROM_VERSION = "frizz:update-restart-from-version"

export type RestartFailureOutcome =
  | { kind: "previous-kept" }
  | { kind: "successor-failed"; version?: string }

/**
 * Which of the two failures a `failed` status is reporting, judged by the version it carries against
 * the one that was running when the operator clicked. Identical (or both absent, from a launcher that
 * names no version) ⇒ the previous version kept running.
 * Different ⇒ the new version answered, so it is the one that failed.
 */
export function restartFailureOutcome(versionAtRequest: string | undefined, status: Pick<FrizzSupervisorStatus, "version">): RestartFailureOutcome {
  if (status.version === versionAtRequest) return { kind: "previous-kept" }
  return { kind: "successor-failed", version: status.version }
}

/** The sentence for the failure panel and the shorter tail the toast appends to "Update & Restart failed". */
export function restartFailureCopy(outcome: RestartFailureOutcome): { summary: string; detail: string } {
  if (outcome.kind === "previous-kept") {
    return {
      summary: "Frizz kept running the previous version",
      detail: "Frizz kept running the previous version, and your threads are unaffected.",
    }
  }
  const name = outcome.version ? `Frizz ${outcome.version}` : "The new version of Frizz"
  return {
    summary: `${name} failed to start`,
    detail: `${name} came up but could not start its board, and the previous version is gone. Restart Frizz from the terminal (npx frizz) and check its log for the reason.`,
  }
}

// ── Which BUILD a tab is talking to (finding 8, audit 2026-09-11) ─────────────────────────────────────
// Only the tab that clicked Update reloads by arming a destination above; every other open tab used to
// ride "restarting" → overlay → "ready" → overlay drops, and keep the OLD web bundle against the NEW
// server. The identity is the artifact digest where the supervisor reports one (frizz-dev's durable
// owner), else the package version (the registry launcher); a supervisor that names neither cannot be
// told apart across a restart, so it never triggers a reload.
export function frizzBuildIdentity(status: FrizzSupervisorStatus | null): string | null {
  return status?.artifactDigest ?? status?.version ?? null
}

/**
 * Reload when a READY answer names a build other than the one this page first saw. Only "ready": a
 * "restarting"/"failed" answer from a successor still serves nothing a reload could load, and the
 * ready answer that follows will carry the same new identity anyway.
 */
export function shouldReloadForNewBuild(seen: string | null, status: FrizzSupervisorStatus | null): boolean {
  if (seen === null || status?.state !== "ready") return false
  const current = frizzBuildIdentity(status)
  return current !== null && current !== seen
}

// ── The restart hold's deadline (finding 1, audit 2026-09-11) ─────────────────────────────────────────
// After a detached handoff the old process exits and every poll of /_frizz/control/status comes back
// null. App used to ignore a null answer entirely, so a successor that never came up left every tab in
// "restarting" behind the hard-blocking overlay, with no message and no way out. The hold now has a
// clock: silence is measured from the first null answer since the supervisor last spoke, and past the
// deadline the overlay stops blocking and says what to do. A poll that gets ANY protocol answer
// (including "restarting" from a durable supervisor still building) resets it — a slow build is not a
// dead board. Three minutes is a deliberate margin over the wait the launcher itself gives a successor
// before it restores the previous version, so the board never gives up before the launcher has.
export const RESTART_HOLD_DEADLINE_MS = 3 * 60_000

export interface RestartHold {
  /** The instant of the first unanswered poll in the current run of silence; null while the supervisor is answering (or nothing is restarting). */
  silentSince: number | null
  /** How long the silence has run as of the latest poll, so the overlay can say `3m` without reading a clock in render. */
  silentForMs: number
  /** Past the deadline: the overlay stops blocking and tells the operator to restart from the terminal. */
  stalled: boolean
}

export const IDLE_RESTART_HOLD: RestartHold = { silentSince: null, silentForMs: 0, stalled: false }

/**
 * One step of the hold, per poll answer. Pure so the deadline is testable as arithmetic rather than
 * through the React effect that drives it: `restarting` is what the board shows after applying this
 * poll, `answered` is whether the poll got a protocol answer at all.
 */
export function nextRestartHold(
  prev: RestartHold,
  poll: { restarting: boolean; answered: boolean; at: number },
  deadlineMs: number = RESTART_HOLD_DEADLINE_MS,
): RestartHold {
  if (!poll.restarting || poll.answered) return IDLE_RESTART_HOLD
  const silentSince = prev.silentSince ?? poll.at
  const silentForMs = Math.max(0, poll.at - silentSince)
  return { silentSince, silentForMs, stalled: silentForMs >= deadlineMs }
}

// ── Which poll answer may settle an optimistic update-restart (pullfrog on #35, 2026-09-11) ──────────
// The button raises the overlay BEFORE its POST is acknowledged, and App used to drop that optimism on
// the first non-"ready" answer from anywhere. But an answer is not a point in time: the board offers a
// retry from "failed", so a "failed" answer whose request went on the wire BEFORE the click lands after
// it — it passed the non-"ready" test, cleared the guard, and once the ack armed a destination the
// very next "ready" (which an updating launcher deliberately keeps reporting, stamped `preparing`,
// while the old child is untouched) reloaded the tab onto the OLD bundle before the handoff began.
// So every answer now carries the instant its request STARTED, the attempt records the instant its
// POST was acknowledged, and only an answer requested at or after the ack can speak for the transition.
// `>=`, not `>`: the wake the ack dispatches refetches within the same millisecond.

export interface StampedSupervisorStatus extends FrizzSupervisorStatus {
  /** Client clock at the moment the request went out — stamped by the shared poll, never on the wire. */
  requestedAt: number
}

export interface RestartAttempt {
  /** The click: the instant the overlay rose optimistically. The record only — the verdict reads `ackedAt`. */
  startedAt: number
  /** The instant the supervisor accepted the transition (the POST resolved); null across the pre-ack window. */
  ackedAt: number | null
  /**
   * The build identity the board showed at the click. A post-ack "ready" naming a DIFFERENT one is the
   * successor itself answering, which settles the attempt as surely as a "restarting" would: the old
   * launcher's drain window can be shorter than one poll, so "restarting" is not guaranteed to be
   * observed at all, and without this the tab waited out the whole hold under an overlay while the
   * new build served (2026-09-11). Absent means no identity was known, so only a non-"ready" settles.
   */
  build?: string | null
}

/** What the board believes about the supervisor, plus the optimistic attempt (if any) it is holding against the poll. */
export interface ControlPlane {
  state: FrizzSupervisorStatus["state"]
  message: string | null
  attempt: RestartAttempt | null
}

/** Can this answer speak for the attempt at all — was its request started at or after the ack? */
export function answerFollowsAck(attempt: RestartAttempt, answer: Pick<StampedSupervisorStatus, "requestedAt">): boolean {
  return attempt.ackedAt !== null && answer.requestedAt >= attempt.ackedAt
}

/**
 * One step of the board's control-plane view, per protocol answer (a null answer is the hold's business,
 * see nextRestartHold). With no attempt pending the answer is simply believed. While one is pending it
 * is held until an answer that FOLLOWS the ack observes the transition — a non-"ready" state — at
 * which point the optimism is server-backed and the attempt is over. A "ready" after the ack stamped
 * `preparing` is the prepare phase and keeps the hold; an unstamped one, or another build's, ends it
 * (answerSettles). Anything requested before the ack, whatever it says, belongs to the world before
 * this attempt and is ignored.
 */
export function nextControlPlane(prev: ControlPlane, answer: Pick<StampedSupervisorStatus, "state" | "message" | "requestedAt" | "artifactDigest" | "version" | "progress" | "preparing">): ControlPlane {
  // An update DOWNLOADING AHEAD of its restart (2026-11-15): the old server is untouched and serving,
  // and the launcher says so with a "prepare" view. The board is believed "ready" for as long as that
  // lasts — no overlay, writes allowed — while the attempt stays held, so this "ready" can neither
  // settle it nor reload the tab onto the old bundle (readyBelieved). The drain's "restarting" settles
  // it as before.
  if (prev.attempt && answerFollowsAck(prev.attempt, answer) && isPreparingUpdate(answer)) {
    return { state: "ready", message: null, attempt: prev.attempt }
  }
  if (prev.attempt && !(answerFollowsAck(prev.attempt, answer) && answerSettles(prev.attempt, answer))) return prev
  return { state: answer.state, message: answer.message ?? null, attempt: null }
}

/** Is the launcher getting an update ready while the running server keeps serving? */
export function isPreparingUpdate(status: Pick<FrizzSupervisorStatus, "state" | "progress"> | null | undefined): boolean {
  return status?.state === "ready" && status.progress?.kind === "prepare"
}

/**
 * A post-ack answer speaks for the attempt when it is not "ready", when it is a different build's
 * "ready", or when it is a "ready" WITHOUT the `preparing` stamp. The supervisor stamps every "ready" it
 * reports while an update is in flight (restart-supervisor.ts status(), in every shell since the server
 * split), so an unstamped one after the ack says no update is running any more: a launcher that died
 * mid-update and was started again on the same build, or one that went back. Holding the attempt
 * against it kept the update control on "Updating…" and the overlay up until a manual reload
 * (2026-12-01, review of #128).
 */
function answerSettles(attempt: RestartAttempt, answer: Pick<StampedSupervisorStatus, "state" | "artifactDigest" | "version" | "preparing">): boolean {
  if (answer.state !== "ready" || answer.preparing !== true) return true
  const build = answer.artifactDigest ?? answer.version ?? null
  return attempt.build != null && build !== null && build !== attempt.build
}

/**
 * The reload branch's gate: only a BELIEVED "ready" — never one read under a pending attempt — may
 * consume an armed destination or chase a new build identity.
 */
export function readyBelieved(plane: ControlPlane, answer: Pick<FrizzSupervisorStatus, "state">): boolean {
  return answer.state === "ready" && plane.attempt === null
}

/** Every supervisor that speaks the control protocol can restart its disposable application child. */
export function canRestart(status: FrizzSupervisorStatus | null): boolean {
  return status !== null
}

/**
 * Should this button offer to UPDATE rather than merely restart?
 *
 * Two conditions, and conflating them was a real shipped bug: `updateRestart` says the verb is WIRED
 * (legacy/static supervisors omit it, so their recovery endpoint is never surfaced as an update), while
 * `updateAvailable` says a newer artifact actually EXISTS. With only the first, a fully up-to-date
 * production Frizz still read "Update Frizz" and a click reinstalled its own version and restarted the
 * app for nothing — measured end-to-end against the published package.
 *
 * `updateAvailable` absent ⇒ treated as available, so a launcher that cannot tell keeps the verb.
 */
export function canUpdateRestart(status: FrizzSupervisorStatus | null): boolean {
  return status?.updateRestart === true && status.updateAvailable !== false
}

/**
 * Is Frizz itself running as a development build? Deliberately strict: an unreachable supervisor, a
 * legacy one that predates the field, and a published Frizz all read the same — NOT a dev build — so a
 * dev-only verb can never appear for someone who merely installed Frizz.
 */
export function isDevFrizzBuild(status: FrizzSupervisorStatus | null): boolean {
  return status?.dev === true
}

export async function getFrizzSupervisorStatus(fetcher: typeof fetch = fetch, timeoutMs = BOOT_STATUS_TIMEOUT_MS): Promise<FrizzSupervisorStatus | null> {
  try {
    // No `no-store`: the launcher answers `no-cache` with a validator, so the browser asks every time and an
    // unchanged status comes back as a bodiless 304 (server restart-supervisor.ts). A launcher from before
    // still says `no-store`, which the browser obeys without being asked.
    // Bounded: a read left pending by a launcher that stopped answering is an answer of nothing, so the
    // restart hold and the card count the silence (BOOT_STATUS_TIMEOUT_MS).
    const signal = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined
    const response = await fetcher("/_frizz/control/status", signal ? { signal } : undefined)
    if (response.status === 401) {
      evictExpiredRemoteSession()
      return null
    }
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return null
    const status = await response.json() as Partial<FrizzSupervisorStatus>
    return status.protocol === 1 && (status.state === "ready" || status.state === "restarting" || status.state === "failed") ? status as FrizzSupervisorStatus : null
  } catch {
    return null
  }
}

async function requestFrizzRestartAction(path: "/_frizz/control/restart" | "/_frizz/control/update-restart", fetcher: typeof fetch): Promise<RestartFrizzResult> {
  const response = await fetcher(path, {
    method: "POST",
    headers: { "cache-control": "no-store" },
  })
  let result: RestartFrizzResult | undefined
  try {
    result = await response.json() as RestartFrizzResult
  } catch {
    // Keep the failure leg actionable even if an old/non-supervised server returned HTML.
  }
  if (!response.headers.get("content-type")?.includes("application/json") || !result || result.protocol !== 1 || (result.state !== "ready" && result.state !== "restarting" && result.state !== "failed")) {
    throw new Error("Frizz restart controls are unavailable for this server")
  }
  if (!response.ok) {
    if (result.current === true) throw new FrizzAlreadyCurrent(result.message ?? "Frizz is already up to date")
    throw new Error(result.message ?? `Restart request failed (${response.status})`)
  }
  if (result.state === "failed") throw new Error(result.message ?? "Frizz did not become ready")
  return result
}

/**
 * "Open Frizz now": the boot in flight stops waiting on a slow runtime download and finishes it in the
 * background. The launcher answers 202 when it delivered the request and 409 when there is no boot to
 * ask (or it predates the control); the boot itself decides, and the next status poll says what it did.
 */
export async function requestFrizzOpenNow(fetcher: typeof fetch = fetch): Promise<{ ok: boolean; message?: string }> {
  try {
    const response = await fetcher("/_frizz/control/open-now", { method: "POST", headers: { "cache-control": "no-store" } })
    const body = await response.json().catch(() => null) as { ok?: boolean; message?: string } | null
    if (response.ok && body?.ok !== false) return { ok: true }
    return { ok: false, message: body?.message ?? "The launcher did not take the request." }
  } catch {
    return { ok: false, message: "The launcher did not answer." }
  }
}

/**
 * "Check for updates": the launcher looks for a newer version now, and answers with the status that look
 * produced. Throws with the launcher's reason when it could not look (npm unreachable, an older launcher).
 */
export async function requestFrizzUpdateCheck(fetcher: typeof fetch = fetch): Promise<FrizzSupervisorStatus> {
  let response: Response
  try {
    response = await fetcher("/_frizz/control/check-update", { method: "POST", headers: { "cache-control": "no-store" } })
  } catch {
    throw new Error("Frizz did not answer")
  }
  const body = await response.json().catch(() => null) as (Partial<FrizzSupervisorStatus> & { error?: string }) | null
  if (!response.ok || body?.protocol !== 1 || !body.state) throw new Error(body?.error ?? `The check failed (${response.status})`)
  return body as FrizzSupervisorStatus
}

/** Restarts the currently promoted artifact through any protocol-compatible supervisor. */
export function requestFrizzRestart(fetcher: typeof fetch = fetch): Promise<RestartFrizzResult> {
  return requestFrizzRestartAction("/_frizz/control/restart", fetcher)
}

/** Reaches the durable frizz-dev supervisor, never the disposable Frizz application child directly. */
export function requestFrizzUpdateRestart(fetcher: typeof fetch = fetch): Promise<RestartFrizzResult> {
  return requestFrizzRestartAction("/_frizz/control/update-restart", fetcher)
}
