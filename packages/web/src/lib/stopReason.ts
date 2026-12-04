import type { LimitPause, LimitWindow, NetworkBlock } from "@frizz/shared"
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
  unknown: "usage limit",
}

/** "5-hour limit", "weekly limit", else "usage limit", lowercase for the middle of a sentence. */
export function limitWindowName(window: LimitWindow | undefined): string {
  return window ? WINDOW_NAME[window] : "usage limit"
}

/**
 * When Frizz continues a limit-killed thread by itself: "at 9:11 PM" (the user's locale wall clock,
 * limitResumeClock), "once the window resets" when it will but no clock is known, and null when it
 * will not, which is the server's word (resolveLimitPause keeps `autoResume` truthful) and means Retry
 * is the way back.
 */
export function limitResumeWhen(p: Pick<LimitPause, "autoResume" | "resumesAt"> | undefined): string | null {
  if (!p?.autoResume) return null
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
