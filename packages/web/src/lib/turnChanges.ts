// WHAT ONE TURN CHANGED, IN ONE PLACE (2026-12-08).
//
// A turn's edits are spread over its tool runs, each behind its own `Ran N tool calls, edited M files`
// digest, and once the turn settles most of those runs are behind the stretch's fold hairline as well
// (lib/stretchFolds). So after a turn there was no one place to read what it changed, which is the review
// other harnesses lead with. A TURN is a stretch as lib/stretchFolds reads one, from a human turn to the
// next, and each settled stretch draws one `Edited N files` row under its newest sign-off, opening onto one
// Edit card per file: every edit the stretch made to that file, across its runs and its messages, in one
// card, the files in the order the turn first touched them.
//
// A stretch draws the row only when:
// - it has a sign-off (lib/signOffs stretchSignOffs, the same reading its fold keeps in view) and is not the
//   newest stretch of a running thread: until the worker has handed the turn back, the work is still the
//   thing to read and the list would grow under the reader;
// - its OPENING human turn is in the loaded page. A page that opens mid-stretch (stretchBounds' -1) has the
//   rest of that turn's edits further up, unloaded, and a row reading `Edited 2 files` over a turn that
//   edited nine is worse than no row. The pane's queue window (ChatView `windowStart`) cuts only what is
//   DRAWN, not what is loaded, so a stretch opened above that cut still counts every message it has;
// - it edited at least one file.
//
// The count is the digest's own rule (lib/toolActivity editedFilesOf, which editedFileCount sums), so the
// number on the row is the number of files under it and agrees with the digests the turn's runs carry. That
// rule leaves out a write that failed or was cancelled, and names every file of a multi-file codex patch.
//
// THE CARDS TAKE COMMENTS AS THE ORIGINAL CARDS DO. A comment on an edit's lines is scoped to the MESSAGE
// that drew the edit (lib/transcriptComments: `sourceId` and `diffEditKey`, keyed by the message's own
// edit list), and a file here can hold edits from several messages. So the edits are read off the same
// PRESENTATION list the transcript draws (lib/toolActivity coalesceToolActivityMessages, which merges a
// run's tool-only messages under the run's first message), and each carries the scope its card in that
// message has: its message's `sourceId`, its key and its place among that message's edits. A comment
// written here is the record a comment written on the original card is.
//
// Pure: the transcript draws the row (ChatView TurnChangesRow).

import { stretchBounds, type FoldMsg } from "./stretchFolds.ts"
import { stretchSignOffs } from "./signOffs.ts"
import { editedFilesOf, type FileWritingTool } from "./toolActivity.ts"
import { messageEditKeys, messageEdits } from "./transcriptComments.ts"

type EditLike = { file: string; old: string; new: string }

/** A call, as much of it as the list reads: what it wrote, and whether it went through. */
export type TurnTool<E extends EditLike = EditLike> = FileWritingTool & { edit?: E; status?: string }

/** A message of the transcript's presentation list: its calls, and its parts where it has them. */
export interface TurnMessage<T extends TurnTool = TurnTool> {
  sourceId?: string
  tools: readonly T[]
  parts?: readonly { kind: string; tools?: readonly T[]; text?: string }[]
}

/** One edit of the turn, with the scope its own card's comments carry (TranscriptComments DiffCommentScope):
 *  its message, its key there and its place among that message's edits. `at` is set only where it is
 *  known without the page: 0 when nothing in its message draws prose before it (DiffAnchor.at). */
export interface TurnEdit<E extends EditLike = EditLike> {
  edit: E
  sourceId?: string
  key: string
  order: number
  at?: number
}

/** One file the turn wrote: every edit it made to it, in order, and every call that wrote it (a call with no
 *  edit to draw, a patch the server could not read back as one diff, still counts it). A failed or cancelled
 *  call wrote nothing and is not here (editedFilesOf); its file is listed only if another write to it went
 *  through. */
export interface TurnFile<T extends TurnTool = TurnTool> {
  file: string
  edits: TurnEdit<NonNullable<T["edit"]>>[]
  tools: T[]
}

export interface TurnChanges<T extends TurnTool = TurnTool> {
  /** The human turn that opened the stretch, by index into the messages. */
  start: number
  /** The stretch's newest sign-off: the row goes under it. */
  signOff: number
  files: TurnFile<T>[]
}

/**
 * Every settled stretch's changed files, oldest first. `messages` is the transcript's message list, which
 * says where the stretches and their sign-offs are; `entries` is its presentation list over the same indices
 * (coalesceToolActivityMessages), which says which message draws each edit. `closedOnly` is the fold's own
 * (lib/stretchFolds stretchFoldRanges), so the sign-off the row goes under is one the fold keeps in view.
 */
export function turnChanges<T extends TurnTool>(
  messages: readonly FoldMsg[],
  entries: readonly { message: TurnMessage<T>; messageIndex: number }[],
  opts: { running: boolean; closedOnly?: (i: number) => boolean },
): TurnChanges<T>[] {
  const stretches = stretchBounds(messages)
  const out: TurnChanges<T>[] = []
  let entry = 0
  stretches.forEach(({ start, end }, k) => {
    // Opened above the loaded page: its count would be partial (see the header).
    if (start < 0) return
    if (opts.running && k === stretches.length - 1) return
    const signOff = stretchSignOffs(messages.slice(0, end + 1), start, opts.closedOnly).at(-1)
    if (signOff === undefined) return
    const files = new Map<string, TurnFile<T>>()
    while (entry < entries.length && entries[entry].messageIndex <= start) entry++
    for (; entry < entries.length && entries[entry].messageIndex <= end; entry++) {
      const { message } = entries[entry]
      const keyed = messageEditKeys(messageEdits(message))
      // The parts in the order the message draws them, as messageEdits walks them; a message with no parts
      // draws its tool band first (ChatView ThreadMessage's legacy branch), so nothing comes before it.
      const runs = message.parts?.length ? message.parts : [{ kind: "tools", tools: message.tools }]
      let prose = false
      for (const part of runs) {
        if (part.kind !== "tools") {
          if (part.text?.trim()) prose = true
          continue
        }
        for (const tool of part.tools ?? []) {
          for (const file of editedFilesOf(tool)) {
            let at = files.get(file)
            if (!at) files.set(file, (at = { file, edits: [], tools: [] }))
            at.tools.push(tool)
            const scope = tool.edit ? keyed.get(tool.edit) : undefined
            if (tool.edit && scope) {
              at.edits.push({ edit: tool.edit as NonNullable<T["edit"]>, sourceId: message.sourceId, key: scope.key, order: scope.order, ...(prose ? {} : { at: 0 }) })
            }
          }
        }
      }
    }
    if (files.size > 0) out.push({ start, signOff, files: [...files.values()] })
  })
  return out
}
