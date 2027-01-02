import { isDirectSubAgent } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { showToast } from "../store.ts"
import { heldCallback, heldKey } from "./heldCallback.ts"

// THE × ON A CHILD-OPERATION ROW — one action, for all three surfaces that list children.
//
// It CLEARS a stale or rested op: it retires it from tracking, which is the escape hatch the × was built
// for (a completion that never landed keeps a thread hostage through the Done-warning count). A running
// row carries none (see `childOpDismisser`). It also stopped a running child until 2026-12-04, when the
// maintainer took every stop out of the board: the reader tells the worker. See AGENTS.md § Prompt first.
// The server still ends a stale op it finds alive before retiring it, which is what the toast reports.
//
// No optimism: the server refreshes the board after it has applied that policy. If a real stop throws,
// it deliberately does not retire the row; the error toast is the only client-side bookkeeping.
// (This lives beside `lib/childOps.ts` rather than inside it because that module is the row's pure
// vocabulary, importable by an SSR test with no store or transport behind it.)
export function dismissChildOp(slug: string, id: string, kind: "AGENT" | "SHELL" = "AGENT"): void {
  const noun = kind === "SHELL" ? "Background shell" : "Sub-agent"
  rpc.stopBackgroundOp({ slug, id })
    .then(({ stopped, note, descendantsStopped }) => {
      // Only the KILL is worth announcing. A clear needs no toast — the row leaving IS the feedback.
      if (!stopped) return
      // The count belongs in the toast because the SUBTREE is the part the operator cannot see: the
      // row they clicked leaves the board either way, and until this stop covered the fan-out its
      // grandchildren kept running and reported back under an agent that was already gone. A
      // descendant frizz failed to stop rides in `note` and outranks the count — that is live work
      // still burning, and it gets the longer toast the error path uses. A shell's `note` carries the
      // other failure only it can have: the kill landed but the WORKER could not be told.
      if (note) return showToast(`${noun} stopped. ${note}`, { duration: 7000 })
      // A shell says who else knows. The worker is not watching the dashboard, and a stop it was never
      // told about leaves it waiting on a watcher that will never report — so "the worker was told" is
      // the half of this action the operator cannot otherwise verify. A sub-agent needs no such line:
      // the provider injects its own stop notification (backend/_live_shell_stop_notice.mts).
      if (kind === "SHELL") return showToast("Background shell stopped — the worker was told")
      showToast(descendantsStopped > 0 ? `Sub-agent and ${descendantsStopped} descendant${descendantsStopped === 1 ? "" : "s"} stopped` : "Sub-agent stopped")
    })
    .catch((error: unknown) => {
      showToast(`Couldn’t stop: ${(error instanceof Error ? error.message : String(error)).slice(0, 100)}`, { duration: 7000 })
    })
}

// What a surface calls. The server refuses a clear from a read-and-answer session (remote-gate.ts), so its
// rows carry no ×.
export function useChildOpDismisser(): typeof childOpDismisser {
  return useReadAndAnswerHost() === null ? childOpDismisser : noDismisser
}

const noDismisser: typeof childOpDismisser = () => undefined

// WHICH rows may carry the ×, on every surface. Three independent reasons to withhold it, and the
// rule is simple: hide the control if it cannot do what it promises. A shell’s × once cleared the row
// and then admitted in a toast that the work was probably still going — a control that lies about what
// it did.
//
//  1. NO ID / A DESCENDANT. Retiring acts on a tracked op BY ITS DISPATCH ID, and a descendant's
//     dispatch lives in an ANCESTOR's transcript — this thread never tracked it, so the call would be
//     a silent no-op. (`stopTask` alone could reach a descendant, but the row would then not clear,
//     which is the same lie in the other direction. The drawer's stop check covers those.)
//  2. RUNNING. Nothing on the board stops running work (2026-12-04, above), whatever the server could
//     reach. Whether a row carries the × is a property of the ROW, never of what kind of thing it is.
//  3. Everything else keeps the ×, every stale and rested row: the click CLEARS a finished op, which is
//     exactly what it claims and works on every runtime.
export function childOpDismisser(
  slug: string,
  op: { id?: string; depth?: number; state?: string },
  kind: "AGENT" | "SHELL" = "AGENT",
): (() => void) | undefined {
  if (!op.id || !isDirectSubAgent(op)) return undefined
  if (op.state === "running") return undefined
  const id = op.id
  // The same function for the same op, so the memoized row it is handed skips a board delta that did not
  // change it (lib/heldCallback.ts).
  return heldCallback(heldKey("dismiss", slug, id, kind), () => dismissChildOp(slug, id, kind))
}
