import type { Backend, LimitPause, LimitWindow, NetworkBlock } from "@frizz/shared"
import { limitResumeClock } from "./activityTime.ts"

// WHY A STOPPED THREAD STOPPED, in one set of words for every surface that says it: the desktop rail's
// tooltip on the yellow [!] (Sidebar sessionIndicatorFor), the drawer's LimitPauseCard (ChatView), and
// the phone row's second line, which has no hover to show that tooltip (mobileBoardRow rowSecondLine).
// Each surface keeps its own sentence around these facts; the facts themselves (which window, when it
// comes back, how the process went) live only here. Until 2026-11-30 each surface spelled the window
// map by hand, three copies and then a fourth (colinhacks/frizz#126), which is how they drift.

/** The window's name as the provider's own line names it. The key stays "session", but Claude Code
 *  calls that window the "5-hour limit" since 2.1.312 ("session limit" before). A Record, so a new
 *  window key fails typecheck here rather than falling through to a generic name somewhere. */
const WINDOW_NAME: Record<LimitWindow, string> = {
  session: "5-hour limit",
  weekly: "weekly limit",
  model: "usage limit",
  plan: "no active plan",
  unknown: "usage limit",
}

/** "5-hour limit", "weekly limit", else "usage limit", lowercase for the middle of a sentence. An account
 *  Claude refuses is no window, and is named whole by limitPauseLabel. */
export function limitWindowName(window: LimitWindow | undefined): string {
  return window ? WINDOW_NAME[window] : "usage limit"
}

/** Whose limit paused a thread, as the card's label and the rail's tooltip both name it. A Record over every
 *  backend, so a new one fails typecheck here: the rail spelled this as `codex ? "Codex" : "Claude"` until
 *  2026-12-07 and called an OpenCode Go pause Claude's. ACP agents keep their limits inside their own CLI,
 *  so one is named generically. */
const LIMIT_PROVIDER: Record<Backend, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  acp: "agent's",
}

/** "Paused by the OpenCode weekly limit", "No active Claude plan": the pause's one sentence, the card's label and
 *  the tooltip's lead. The usage card says "No active plan" of the same account, and Claude's refusal does not tell a
 *  plan that ended from a payment past due, so this says neither. */
export function limitPauseLabel(p: Pick<LimitPause, "backend" | "window"> | undefined): string {
  if (p?.window === "plan") return `No active ${LIMIT_PROVIDER[p.backend]} plan`
  return `Paused by the ${p ? LIMIT_PROVIDER[p.backend] : "provider's"} ${limitWindowName(p?.window)}`
}

/**
 * When Frizz continues a limit-killed thread by itself: "at 9:11 PM" (the user's locale wall clock,
 * limitResumeClock), "once the window resets" when it will but no clock is known, what an ended plan waits
 * on instead (nothing about it resets), and null when it
 * will not, which is the server's word (resolveLimitPause keeps `autoResume` truthful) and means Retry
 * is the way back. `account` is the one the thread was started on, if any, which no other takes over from.
 */
export function limitResumeWhen(p: Pick<LimitPause, "autoResume" | "resumesAt" | "window"> | undefined, account?: string): string | null {
  if (!p?.autoResume) return null
  if (p.window === "plan") return account ? "once the plan is renewed" : "once another account takes over or the plan is renewed"
  return p.resumesAt ? `at ${limitResumeClock(p.resumesAt)}` : "once the window resets"
}

/** What stopped a thread whose request never reached the model (NetworkBlock). A refusal is true whether it
 *  was Anthropic's own policy or a gateway on this network, which is why it names neither; offline is the
 *  machine having no route at all. A block from an older server carries no cause, and was a refusal. */
export function networkBlockLabel(b: Pick<NetworkBlock, "cause"> | undefined): string {
  return b?.cause === "offline" ? "Couldn't reach Anthropic" : "Blocked before reaching Anthropic"
}

/** The phone row's shorter words for the same stop. */
export function networkBlockShortLabel(b: Pick<NetworkBlock, "cause"> | undefined): string {
  return b?.cause === "offline" ? "Connection lost" : "Network blocked"
}

/** When Frizz continues a network-blocked thread: once its probe reaches the API again, and null when it
 *  will not (an outage over a day old, or continues the network kept refusing; NetworkBlock.autoResume),
 *  where Retry is the way back. */
export function networkResumeWhen(b: Pick<NetworkBlock, "autoResume"> | undefined): string | null {
  return b?.autoResume ? "once reachable" : null
}

/** How a stalled thread's process went. The server's `crashed` bit (exited with a turn in flight or live
 *  background work) picks the words; the mark and the Retry treat both stops alike. */
export function stallReason(crashed: boolean | undefined): string {
  return crashed === true ? "the agent exited mid-turn" : "the agent's process exited"
}
