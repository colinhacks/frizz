// ONE QUESTION, ONE CARD — folding a ```question fence into the registered question it restates, and
// taking its POSITION while doing it (see PLACEMENT at the foot of this file: the fence's slot is where
// the registered card renders, so a worker can write the ask into the middle of its own handoff).
//
// A worker can ask the same question twice at one rest: register it with `ask` (a row, the durable
// form) and then, at sign-off, write it again as a ```question fence because the contract says the
// fence is the handback. Both producers reach QuestionBlockCard, so the transcript drew the question
// twice, back to back, on the thread page and the queue card (maintainer 2026-08-28: "Same question
// showing up twice in a row" — a release go/no-go registered at 10:11 and re-fenced at 10:11 with
// "(also on the board as a card)" appended, after two PR-watcher wakes had buried the first fence).
//
// The REGISTERED card is the one that survives, and it is not a coin toss: answering it settles the
// row, which is what un-gates `done` and dequeues the thread; answering the fence sends a plain
// follow-up and leaves the row open behind it, so the worker wakes to an answer it cannot `done` past.
// (lib/registeredDone.ts folds the other way — a fenced done beside a registered one keeps the message's
// card — because there the two are the same bytes and nothing is settled by which one is drawn.)
//
// A fence is folded only when it demonstrably RESTATES a registration standing at the SAME REST. A
// different question fenced beside a registered one still renders — the fold never hides a question
// the human has not seen elsewhere on the page. The text rule is deliberately loose about markup (the
// fence wraps `code` and [links](…) that the registration's plain string cannot carry) and about
// trailing prose (the worker appends a parenthetical), and strict about the question itself.
import { type AskedQuestion, mayHoldQuestionFence, questionFenceBlocks, questionHandles, type RegisteredQuestionView } from "@frizz/shared"
import { isHumanTurn } from "./messagePresentation.ts"
import { type AnchorMessage, questionsByAnchor, restEnd } from "./questionAnchor.ts"
import { type MessageSegment, parseQuestionBlock, questionFenceIdsIn, splitQuestionBlocks } from "./questionBlocks.ts"
import { keptSignOffIndices, stretchBounds } from "./stretchFolds.ts"

/** The rest a question's anchor closes: the index of its first message — the one after the previous
 *  human turn — or 0 for an anchor above the loaded window, whose rest is off the page entirely. */
function restStart(messages: readonly AnchorMessage[], anchor: number): number {
  for (let i = anchor; i >= 0; i--) {
    if (isTurn(messages[i])) return i + 1
  }
  return 0
}

/** Same turn test as questionAnchorIndex: a human turn closes a rest; punctuation does not. */
function isTurn(m: AnchorMessage): boolean {
  return m.role === "user" && m.kind !== "event" && m.kind !== "reasoning"
}

/** The registered questions STANDING at each message, keyed by message index: every message of the
 *  rest a question was asked at AND of every rest after it, so a fence anywhere from the ask onward can
 *  be checked against it. A question stands until it is answered or withdrawn, and the human can reply
 *  past one without answering it (the composer is right there) — the worker's NEXT handoff then names
 *  it again, and that fence must fold and place exactly as one at the asking rest does. Until
 *  2026-08-28 only the asking rest saw it, so a placement marker in a later handoff drew nothing and the
 *  card fell back to its anchor — a rest above the queue card's window, which pinned it at the very top
 *  of the card while the handoff below spoke of it as if it sat right there (maintainer: "why is the
 *  question showing up above my last message?"). A group anchored above the loaded window (-1) stands at
 *  every loaded message: its rest is off the page, and everything on the page is later. Human turns map
 *  to nothing — a wake carries no fence of the worker's. */
export function registeredStandingAt<Q extends { askedAt: string }>(
  messages: readonly AnchorMessage[],
  questions: readonly Q[],
): Map<number, Q[]> {
  const byMessage = new Map<number, Q[]>()
  // The ASKING rest, not a later claim: a fence restating the question folds from where it was asked on.
  for (const [anchor, group] of questionsByAnchor(messages, questions, { claims: false })) {
    for (let i = restStart(messages, anchor); i < messages.length; i++) {
      if (isTurn(messages[i])) continue
      const at = byMessage.get(i)
      if (at) at.push(...group)
      else byMessage.set(i, [...group])
    }
  }
  return byMessage
}

// Shorter than this and a match says nothing — "Proceed?" restates every go/no-go ever asked.
const MIN_MATCH = 12

/** Markup-blind, whitespace-blind, case-blind text: what the two producers have in common once the
 *  fence's markdown is gone. */
function normalize(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

/** The question proper: everything up to and including the first `?`, or nothing when there is none. */
function head(text: string): string | undefined {
  const at = text.indexOf("?")
  return at === -1 ? undefined : text.slice(0, at + 1)
}

/** Does this ```question fence body restate one of `registered`? The fence's context (its prose above
 *  the option run) either contains the registered question, is a prefix of it, or asks the same thing —
 *  carries its `?`-terminated head, or opens with one the registration carries — with different context
 *  around it. */
export function fenceRestatesRegistered(
  body: string,
  registered: readonly Pick<RegisteredQuestionView, "spec">[],
): boolean {
  if (registered.length === 0) return false
  const context = normalize(parseQuestionBlock(body, "question").contextMd)
  if (context.length < MIN_MATCH) return false
  const contextHead = head(context)
  return registered.some(({ spec }) => {
    const asked = normalize(spec.question)
    if (asked.length < MIN_MATCH) return false
    if (context.includes(asked) || asked.startsWith(context)) return true
    const askedHead = head(asked)
    if (askedHead !== undefined && askedHead.length >= MIN_MATCH && context.includes(askedHead)) return true
    return contextHead !== undefined && contextHead.length >= MIN_MATCH && asked.includes(contextHead)
  })
}

// ---- PLACEMENT: the marker says WHERE the registered card renders ----
//
// An empty ```question qst_… fence is a PLACEMENT MARKER: the registered card whose id it names renders
// in its slot, so a worker can couch a question inside its own handoff — the setup above it, the card,
// then what happens either way — instead of every card landing at the tail of the rest.
//
// It has been in and out once. Built 2026-08-28 (maintainer: "it's kind of nice that they can couch a
// registered question within some copy"), it placed the rest's WHOLE group at the first standing fence,
// with a text-match fallback for a worker that re-fenced the question in prose. Retired 2026-08-30 on
// usage data (15 of 17 real markers sat at the tail, where the card lands with no marker at all). Back
// on 2026-09-11 for a different reason than couching: the free-form ```question fence — a question
// written INTO a fence body — is retired from the contract outright (shared QUESTION_FENCE_RETIRED_AT),
// because a fence's answer is bytes in a later message that nothing tracks, and settling one means
// guessing (PR #33, declined). The marker is the ONE fence a worker still writes, and it is safe
// precisely because it names a ROW: the row is open or answered, and nothing about the fence is ever
// inferred (maintainer 2026-09-11: "a version of the question fence that just contains a reference to
// a specific registered question. Any question identifier that doesn't show up inside one of these
// question reference fences can just show up at the end").
//
// PLACEMENT IS PER QUESTION, BY ID, AND NOTHING ELSE. One marker places exactly the question it names;
// a rest's other questions render at the anchor as they always did; a marker naming an id that is not
// standing at its message draws nothing (the fold below). The 2026-08-28 text-match placement is NOT
// back: prose that restates a registration still FOLDS (draws nothing, so an old-contract worker's
// re-fenced question is never a second card) but never places, because a fuzzy match is exactly the
// guess the marker exists to remove.
//
// THE ANSWERS STILL SEND AS ONE UNIT. The `answerQuestions` RPC takes every staged answer in one call
// (a per-question send would half-wake the worker), so scattering the cards through the prose cannot
// scatter the Send: the cards share ONE answering state (RegisteredQuestionCards' provider) and the
// rest's stack at the anchor carries the one "Send answers" for all of them, placed or not.
//
// NOTHING IS EVER LOST BY OMISSION. A rest whose message names none of its registrations renders them
// at the anchor exactly as before — the worker chooses the position, never whether the human sees it.
// And the placement is NOT confined to the asking rest: a worker that rests again after the human
// replied past the question writes its marker into THAT handoff, and the marker takes there.
//
// THE QUESTION FENCE IS A MARKER TOO (2026-10-13). A worker now ASKS by writing a structured ```question
// fence whose `id:` is its own handle for the question (shared question-fence.ts); the server registers
// that fence as a row, and a later fence carrying `id:` alone references the row. Both name the row, so
// both place it, by the same rule as the empty marker: the newest message naming it from its claiming rest
// (since 2026-11-10, every one after the human's last turn before that newest one — placeQuestions)
// on is where its card draws, answerable, with the rest's one Send. The name is matched against the row's
// minted id and every handle in its tree (questionNames) — a follow-up's handle names the whole card.
//
// THE SCAN STARTS AT THE NEWEST REST THAT CLAIMS THE QUESTION (2026-10-05) — lib/questionAnchor: the
// rest that asked it, or a later one whose ```awaiting fence names it under `questions:`. A marker in the
// asking handoff therefore keeps the card in that prose for as long as no later rest claims it, which is
// the point: a question stays embedded where the worker couched it, and a later rest that says nothing
// about it leaves it there. A later fence that names it moves it to that rest — into its prose if a
// marker there places it, otherwise under the fence. (From 2026-09-13 the scan instead started at the
// CURRENT rest whenever the thread was at rest, so every marker but the newest handoff's stopped placing
// and every open card fell to the tail — the stacking the maintainer reported on 2026-10-01.)

/** The registration a ```question fence STANDS FOR, if any: the one its info-string id names, else the
 *  one its prose restates. The id is exact and the prose is not, so a worker that writes
 *  ```question qst_ab12cd34 never depends on the text rule below. */
export function fenceStandsFor<Q extends Pick<RegisteredQuestionView, "id" | "spec">>(
  seg: Extract<MessageSegment, { kind: "question" }>,
  registered: readonly Q[],
): Q | undefined {
  if (seg.registeredId) return registered.find((q) => q.id.toLowerCase() === seg.registeredId)
  return registered.find((q) => fenceRestatesRegistered(seg.text, [q]))
}

// ---- NAMES: what a fence may call a registered question ----
//
// A row answers to its minted id (`qst_…`, what a legacy marker and an `id: qst_…` reference write) and,
// when a ```question fence registered it, to every HANDLE in its tree — the worker's own id on the root and
// on each follow-up (shared questionHandles). A follow-up's handle names the ROOT: the follow-up has no
// card of its own, it opens inside its parent's. A handle names one OPEN row at a time, but a settled
// question's id may be asked again (server question-fences.ts), so a name can belong to several rows over a
// thread's life. A message that mentions such a name carries which row it meant there (`questionOwners`,
// lib/questionOwners), and every reader below resolves through it.

/** Every name this row answers to, lowercased. (`handle` alone, for a row known only by it — a question
 *  that closed without an answer, which the board lists without its tree.) */
export function questionNames(q: { id: string; spec?: AskedQuestion; handle?: string }): string[] {
  const names = [q.id.toLowerCase()]
  if (q.spec) for (const h of questionHandles(q.spec)) names.push(h.toLowerCase())
  else if (q.handle) names.push(q.handle.toLowerCase())
  return names
}

/** The row a fence's id names — by minted id or by any handle in its tree — or undefined. `owners` is the
 *  message's own reading of a name several rows carry (lib/questionOwners); without one, the first match. */
export function resolveQuestionName<Q extends { id: string; spec?: AskedQuestion; handle?: string }>(name: string, rows: readonly Q[], owners?: ReadonlyMap<string, string>): Q | undefined {
  const n = name.toLowerCase()
  const owner = owners?.get(n)
  if (owner !== undefined) {
    const row = rows.find((q) => q.id === owner)
    if (row) return row
  }
  return rows.find((q) => questionNames(q).includes(n))
}

/** Does this message name questions, and was every one it names closed without an answer — withdrawn by
 *  the worker or dismissed by the human? `rows` are the thread's fence rows, a closed one carrying
 *  `closed` (RegisteredQuestionCards useFenceQuestions). What folds an earlier sign-off away once a later
 *  one follows it (lib/signOffs stretchSignOffs). A name no row answers to yet is not closed. */
export function namesOnlyClosedQuestions<Q extends { id: string; spec?: AskedQuestion; handle?: string; closed?: string }>(
  m: { text: string; refusedFences?: ReadonlySet<string>; questionOwners?: ReadonlyMap<string, string> },
  rows: readonly Q[],
): boolean {
  const names = placementNamesIn(m.text, m.refusedFences)
  return names.length > 0 && names.every((n) => resolveQuestionName(n, rows, m.questionOwners)?.closed !== undefined)
}

/** Does `name`, written in this message, mean question `id`? Always, unless the message records that the
 *  name meant another row there (a settled id asked again — lib/questionOwners). */
export function nameMeans(m: { questionOwners?: ReadonlyMap<string, string> }, name: string, id: string): boolean {
  const owner = m.questionOwners?.get(name)
  return owner === undefined || owner === id
}

/** Every name a message PLACES, lowercased, in order: its legacy empty markers' `qst_…` ids, and the ids
 *  of its question fences that ask or reference (lib/questionBlocks questionFenceIdsIn). On a legacy
 *  thread the second list is empty in practice — those workers never learned the grammar, and no row of
 *  theirs carries a handle for it to match. A fence the server REFUSED (`refused`, the message's
 *  `refusedFences`) places nothing: reusing an id does not move that id's card. */
export function placementNamesIn(text: string, refused?: ReadonlySet<string>): string[] {
  if (!mayHoldQuestionFence(text)) return []
  return [...markerIdsIn(text), ...questionFenceIdsIn(text, refused)]
}

export interface QuestionPlacement<Q> {
  /** The questions placed INTO each message, keyed by the index of the message whose marker places
   *  them, in registration order. */
  placed: Map<number, Q[]>
  /** Every placed question's id — what the anchor path subtracts, so a placed card is drawn once. */
  placedIds: Set<string>
}

/** The ids a message's markers name, lowercased, in order — the empty-bodied ```question qst_… fences
 *  only. A fence WITH a body is a legacy question (or, under the new contract, prose), never a marker. */
export function markerIdsIn(text: string): string[] {
  if (!text.includes("```question")) return []
  return splitQuestionBlocks(text).flatMap((seg) => seg.kind === "question" && seg.registeredId && seg.text.trim() === "" ? [seg.registeredId] : [])
}

/** Where each registered question's card is at HOME, given what the messages from its claiming rest
 *  onward actually wrote: ONE message, the newest SIGN-OFF naming it since the human's last turn before the
 *  newest message naming it (`signOff`, server sign-offs.ts), or the newest naming of that stretch when no
 *  sign-off in it names the question. A question no loaded message names is absent from `placed` and
 *  renders at its anchor. Human turns never place anything — a wake carries no marker of the worker's.
 *
 *  THE HOME IS NOT THE ONLY LIVE CARD (2026-11-14). Every fence naming an open question draws it live and
 *  answerable, all sharing one answer (ChatView's question-fence path): a later sign-off naming it again
 *  says it is still open, which is no reason to grey it where it was asked (maintainer 2026-11-14: "There's
 *  no reason to automatically gray out a question just because it's been reiterated by a later sign-off
 *  message"). From 2026-11-06 to then, every naming but this one drew a greyed read-only copy. What the
 *  home still decides: the message a fold never hides (lib/stretchFolds is the net under a sign-off that
 *  forgot a question), the rest whose stack carries the Send where no prompt box sends, and that the card
 *  leaves its anchor group.
 *
 *  IN THE NEWEST SIGN-OFF (2026-11-11). A sign-off is the whole handoff now and replaces the one before it:
 *  it names every open question (scheduler SOURCE 18 refuses one that does not), and the board folds
 *  everything since the human's last message behind one row except that sign-off (lib/stretchFolds). So it
 *  is the card the human reads, and an earlier naming in the same stretch is folded away (maintainer
 *  2026-11-11: "That way, there's only one copy of each question"). A naming that is no sign-off
 *  (narration mid-turn) never takes the home from one that is. Since 2026-11-16 every sign-off of the
 *  stretch stays in view and adds to the one before it, so a question is named once per human message and
 *  its home is, in practice, the sign-off that asked it.
 *
 *  Until 2026-11-09 it was simply the LAST message naming it — the newest handoff, on the reading that an
 *  older placement is history. It is not history while the human has not come back since: the worker had
 *  written a write-up with six questions each under the paragraph it decided, another thread's steer woke
 *  it before the human read any of it, and it rested again on a two-line note re-listing all six as `id:`
 *  references (the maintainer's own instructions ask for every open question at every rest). Every card
 *  left the write-up for the foot of that note, stacked with no lead-in, and the write-up drew read-only
 *  copies in its slots (maintainer 2026-11-09: "I had a perfect write-up with a bunch of nicely
 *  interleaved questions … then it just kind of tacked all those same questions on at the end, in no
 *  particular order and with no preamble or lead-up"). The first fix kept the card in the FIRST message of
 *  that stretch and greyed every later naming, and the next day a triage thread that re-listed one open
 *  question in each of a dozen reports showed it greyed in the newest one, twelve hours below its live
 *  card (maintainer 2026-11-10: "That question is grayed out. But I haven't sent any messages in the
 *  meantime"). From 2026-11-10 it was live in every message of the stretch naming it, which drew each
 *  re-listing as another live card; 2026-11-11 answered both reports at the source instead — the re-listing
 *  is refused, and the newest sign-off is complete and the only message of the stretch left unfolded. */
export interface StretchSignOffOpts {
  /** Precomputed kept sign-off indices (lib/stretchFolds keptSignOffIndices) so collapsing, placement,
   *  and deduplication share one reading. Computed from `messages` and `closedOnly` when omitted. */
  keptSignOffs?: ReadonlySet<number>
  closedOnly?: (i: number) => boolean
}

export function placeQuestions<Q extends Pick<RegisteredQuestionView, "id"> & { askedAt: string; spec?: AskedQuestion }>(
  messages: readonly AnchorMessage[],
  questions: readonly Q[],
  opts?: StretchSignOffOpts,
): QuestionPlacement<Q> {
  const placed = new Map<number, Q[]>()
  const placedIds = new Set<string>()
  if (questions.length === 0) return { placed, placedIds }
  const kept = opts?.keptSignOffs ?? keptSignOffIndices(messages, opts?.closedOnly)
  // One parse per marker-bearing message, however many questions are open.
  const markersAt = new Map<number, string[]>()
  const markersOf = (i: number): string[] => {
    let ids = markersAt.get(i)
    if (ids === undefined) {
      const m = messages[i]
      ids = m.role === "assistant" && m.text ? placementNamesIn(m.text, m.refusedFences) : []
      markersAt.set(i, ids)
    }
    return ids
  }
  for (const [anchor, group] of questionsByAnchor(messages, questions)) {
    for (const q of group) {
      const names = questionNames(q)
      // The namings since the human's last turn: a turn of theirs before the next naming starts over.
      let stretch: number[] = []
      let humanSince = false
      for (let i = restStart(messages, anchor); i < messages.length; i++) {
        if (isHumanTurn(messages[i])) humanSince = true
        if (isTurn(messages[i])) continue
        if (!markersOf(i).some((n) => names.includes(n) && nameMeans(messages[i], n, q.id))) continue
        if (humanSince) stretch = []
        stretch.push(i)
        humanSince = false
      }
      if (stretch.length === 0) continue
      // The FIRST kept sign-off of the stretch naming it (aligned with lib/stretchFolds keptSignOffIndices —
      // honoring both `closedOnly` and `doneTurnStart`), or the first naming when no kept sign-off does.
      const signed = stretch.filter((i) => kept.has(i))
      const at = signed.length > 0 ? signed[0] : stretch[0]
      const here = placed.get(at)
      if (here) here.push(q)
      else placed.set(at, [q])
      placedIds.add(q.id)
    }
  }
  return { placed, placedIds }
}

/** Question row ids that should NOT draw a card in each message — keyed by message index (absent on
 *  messages that suppress nothing, preserving Message's memo boundary).
 *
 *  Aligns question rendering with collapsing (`stretchBounds` + `keptSignOffIndices` from lib/stretchFolds):
 *  1. Within ONE stretch (between human turns — separated only by automation wakes), each question row has
 *     ONE canonical slot: the FIRST kept sign-off in that stretch naming it (honoring `closedOnly` and
 *     `doneTurnStart`), or the first naming in the stretch when no kept sign-off does. Every other naming
 *     of the same row inside that SAME stretch is suppressed, so two visible back-to-back sign-offs never
 *     draw the same card twice and a folded pre-`done` or withdrawn sign-off never suppresses a visible one.
 *     Across a human turn (a different stretch), each stretch computes its own slot independently.
 *  2. An `id:`-only reference (`form === "ref"`) stamped AFTER the row was already answered (`settledAt`)
 *     is always suppressed: the question is already closed and answered above, so drawing a read-only
 *     `Answered` copy below the `Answers` bubble only repeats it. */
export function suppressedQuestionIdsByMessage<
  Q extends { id: string; spec?: AskedQuestion; handle?: string; settledAt?: string },
>(
  messages: readonly AnchorMessage[],
  rows: readonly Q[] | undefined,
  opts?: StretchSignOffOpts,
): Map<number, ReadonlySet<string>> {
  const out = new Map<number, Set<string>>()
  if (!rows?.length || messages.length === 0) return out
  const kept = opts?.keptSignOffs ?? keptSignOffIndices(messages, opts?.closedOnly)
  const add = (at: number, rowId: string) => {
    let set = out.get(at)
    if (!set) out.set(at, (set = new Set()))
    set.add(rowId)
  }
  for (const { start, end } of stretchBounds(messages)) {
    const namings = new Map<string, number[]>()
    for (let i = Math.max(start + 1, 0); i <= end; i++) {
      const m = messages[i]
      if (m.role !== "assistant" || m.kind || !m.text || !mayHoldQuestionFence(m.text)) continue
      const msgAtMs = m.at ? Date.parse(m.at) : Number.NaN
      const askedHere = new Set<string>()
      const refsHere = new Set<string>()
      const seenHere = new Set<string>()
      for (const b of questionFenceBlocks(m.text)) {
        if (b.read.form === "invalid") continue
        const id = b.read.id.toLowerCase()
        if (m.refusedFences?.has(id)) continue
        const target = b.read.form === "ask" && b.read.when ? b.read.when.parent.toLowerCase() : id
        const row = resolveQuestionName(target, rows, m.questionOwners)
        if (!row) continue
        if (b.read.form === "ref") refsHere.add(row.id)
        else askedHere.add(row.id)
        seenHere.add(row.id)
      }
      for (const rowId of seenHere) {
        const row = rows.find((r) => r.id === rowId)!
        const settledMs = row.settledAt ? Date.parse(row.settledAt) : Number.NaN
        if (!askedHere.has(rowId) && refsHere.has(rowId) && Number.isFinite(msgAtMs) && Number.isFinite(settledMs) && msgAtMs > settledMs) {
          add(i, rowId)
          continue
        }
        const list = namings.get(rowId)
        if (list) list.push(i)
        else namings.set(rowId, [i])
      }
    }
    for (const [rowId, indices] of namings) {
      if (indices.length <= 1) continue
      const signed = indices.filter((i) => kept.has(i))
      const home = signed.length > 0 ? signed[0] : indices[0]
      for (const i of indices) {
        if (i !== home) add(i, rowId)
      }
    }
  }
  return out
}

/** The placement as a surface that draws messages from `start` onward can honour it: a card placed by a
 *  marker in a message ABOVE `start` has no message to render in, so it leaves `placed` and goes back to
 *  its anchor group, which that surface draws at the top of what it shows — card and Send together. The
 *  queue card is the surface: its window is cut at the previous rest, and since 2026-10-05 a marker in an
 *  older rest keeps placing until a later fence claims the question. Left in, the card vanished and its
 *  rest's Send flushed alone above the window, with nothing to answer. */
export function placedFrom<Q extends Pick<RegisteredQuestionView, "id">>(placement: QuestionPlacement<Q>, start: number): QuestionPlacement<Q> {
  if (start <= 0) return placement
  const placed = new Map<number, Q[]>()
  const placedIds = new Set<string>()
  for (const [at, group] of placement.placed) {
    if (at < start) continue
    placed.set(at, group)
    for (const q of group) placedIds.add(q.id)
  }
  return { placed, placedIds }
}

/** The rest each PLACED question sits in, as the index of the message closing it. A rest whose every
 *  card is inside its prose has no stack of its own, so this is where the surface draws that rest's Send
 *  — and only there: a Send-only stack at the transcript's tail with nothing above it to answer is the
 *  2026-09-13 report ("How did this thread pause without a sign-off?"). */
export function placedRestEnds<Q>(messages: readonly AnchorMessage[], placement: QuestionPlacement<Q>): Set<number> {
  const ends = new Set<number>()
  for (const at of placement.placed.keys()) ends.add(restEnd(messages, at))
  return ends
}
