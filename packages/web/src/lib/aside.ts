import type { AsideRunView, AsideStatus } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { showToast, store } from "../store.ts"
import { parseSentComments } from "./transcriptComments.ts"

// ASKING ASIDE (server aside.ts): a read-only question about a thread's conversation that the thread never
// sees. Asked from the prompt box (`/btw`, lib/threadCommands) and from a comment on a passage
// (TranscriptComments). The answer is drawn where the thread's asides live: the rail beside it when one is
// drawn (FocusRail), otherwise over its prompt box (AsideAnswer).

// Two counts, because an ask held `whenTaken` is sent before it can be shown. `sent` numbers every ask in
// the order it was asked; `shown` is the number of the one on screen. A reply names the answer on screen only
// if it is that one, and a held ask the server takes replaces it only if it was asked after it: so a late
// reply never replaces a newer answer, and a held ask the server refuses never stops the one on screen from
// being named. A refused ask leaves nothing on screen (`shown` 0), so a held one taken after it shows.
let sent = 0
let shown = 0

/** Ask `question` aside about thread `slug`. Its answer shows from the moment it is asked, and `putBack`
 *  restores what the question was taken from if the server refuses it; or, `whenTaken`, only once the
 *  server has taken it, for a comment card that holds the question until then (TranscriptComments), so the
 *  answer never opens over the card. Settles true once the server has taken the question, false if it
 *  refused. */
export function askAside(slug: string, question: string, { putBack, whenTaken = false }: { putBack?: () => void; whenTaken?: boolean } = {}): Promise<boolean> {
  const mine = ++sent
  if (!whenTaken) {
    shown = mine
    store.aside = { slug, question }
  }
  return rpc.askAside({ slug, question }).then(
    (res) => {
      if (whenTaken ? mine > shown : mine === shown && store.aside?.slug === slug) {
        shown = mine
        store.aside = { slug, question, id: res.id }
      }
      return true
    },
    (error: Error) => {
      // Refused, it is no longer on screen, and a held ask the server takes may show in its place.
      if (!whenTaken && mine === shown) {
        shown = 0
        if (store.aside?.slug === slug) store.aside = null
      }
      putBack?.()
      showToast(`Ask aside failed: ${error.message.slice(0, 120)}`)
      return false
    },
  )
}

/** The question and answer as one block of text, for the prompt box. */
export function asideTranscript(question: string, answer: string): string {
  return `Asked aside: ${question.trim()}\n\n${answer.trim()}`
}

/** The question as a heading: the typed words, or, for a question that was only comments, theirs. */
export function asideHeading(question: string): string {
  const sent = parseSentComments(question)
  if (!sent) return question.trim()
  return sent.note.trim() || sent.items.map((item) => item.text.trim()).join(" · ")
}

export const asideUnfinished = (status: AsideStatus | undefined): boolean => status === "waiting" || status === "running"

/** The line under an aside's answer while it is not done, or what went wrong; null once it is answered. */
export function asideStatusLine(run: AsideRunView | undefined, error: Error | null): { failed?: true; text: string } | null {
  if (error) return { failed: true, text: error.message || "This aside is no longer available. Ask again." }
  if (!run) return { text: "Starting…" }
  if (run.status === "waiting") return { text: run.ahead ? `${run.ahead} ahead in queue…` : "Queued…" }
  if (run.status === "running") return { text: run.answer ? "Answering…" : run.steps.at(-1) ?? "Reading thread…" }
  if (run.status === "failed") return { failed: true, text: run.error ?? "Couldn't answer." }
  return null
}
