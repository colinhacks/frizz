import { createContext, memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react"
import { useSnapshot } from "valtio"
import { QueryClientContext } from "@tanstack/react-query"
import { ArrowUp, FileText, Loader2, Mic, Paperclip, Plus, X } from "lucide-react"
import { ATTACHMENT_ACCEPT, ATTACHMENT_MAX_BYTES, isAllowedAttachmentName, type ThreadSkill } from "@frizz/shared"
import { openLightbox, showToast } from "../store.ts"
import { leavePromptBox } from "../lib/arrowNav.ts"
import { composerAttachmentKind, joinComposerValue, splitComposerValue } from "../lib/imagePaths.ts"
import { splitProseByTokens } from "../lib/composerContext.ts"
import { boxKey, isForcedSendChord, shouldInterruptSubmitComposerEnter, shouldRestoreOptionEnterNewline, shouldSubmitComposerEnter } from "../lib/composerKeyboard.ts"
import { composerRail, MIC_GLYPH, PAPERCLIP_GLYPH, PROMPT_BOX_CORNER, PROMPT_FOOTER_ROW, PROMPT_LEAD_HEIGHT, PROMPT_LEAD_TEXT_TOP, PROMPT_ROW_INSET, PROMPT_ROW_INSET_SINGLE_LINE, PROMPT_TEXT_LEFT, RAIL_MARK_SQUARE, SEND_SOLO_WIDTH, sendSplitWidth } from "../lib/iconRhythm.ts"
import type { SendMode } from "../lib/sendMode.ts"
import { SendSplitButton } from "./SendSplitButton.tsx"
import { paneEnabled } from "../store.ts"
import { sendAndNext } from "../lib/threadPane.ts"
import { useDictation } from "../lib/dictation.ts"
import { prefs } from "../lib/prefs.ts"
import { DictationLevel } from "./DictationLevel.tsx"
import { apiBase, projectApiBase } from "../lib/base-path.ts"
import { takesBinaryUploads, uploadAttachment, uploadAttachments } from "../lib/attachmentUpload.ts"
import { useProjectScope } from "../lib/projectScope.tsx"
import { SUPERVISOR_STATUS_KEY } from "../api/supervisorStatus.ts"
import type { FrizzSupervisorStatus } from "../api/restart.ts"
import { localImageSrcSet, localImageUrl } from "../lib/markdownTargets.ts"
import { devicePixels } from "../lib/pictureWidth.ts"
import { learnLoadedImageSize } from "../lib/imageSizes.ts"
import { rememberUploadedFile, uploadedFile, useUploadedFileUrl } from "../lib/uploadedFiles.ts"
import { localFileDragProps } from "../lib/localFileDrag.ts"
import { lightboxImageFor } from "../lib/lightbox.ts"
import { openLocalPath } from "../lib/local-file-links.ts"
import { basename } from "../lib/paths.ts"
import { useKeyboardInset, useUndoKeyboardPan } from "../lib/keyboardInset.ts"
import { attachTrayDrawn, attachTrayHeight, keyboardHeightFrom, keyboardSlot, latchKeyboard, yieldDelay, type AttachTrayState, type KeyboardLatch } from "../lib/attachTray.ts"
import { PhoneAttachTray, readFollower, type AttachTrayRow, type FollowerReading } from "./PhoneAttachTray.tsx"
import { prefersReducedMotion } from "../lib/sheet.ts"
import { useFileDropZone, type FileIntakeHandle, type SurfaceFileDrop } from "../lib/fileDrop.ts"
import { BELOW_LINE, useSlashTypeahead } from "./SlashTypeahead.tsx"
import { useKeptSelection } from "../lib/composerSelection.ts"
import { fitTextareaHeight } from "../lib/textareaHeight.ts"
import { useDraft } from "../lib/drafts.ts"
import { NO_AUTOFILL } from "../lib/autofill.ts"

/** Box px between an inline lead's right edge and the first letter after it (Composer's `lead`). */
const LEAD_GAP = 6

// The shared prompt composer: one rounded bordered box
// holding a borderless auto-growing textarea plus a small round accent send button hovering INSIDE
// at the bottom-right. Grows with content up to maxHeight, then scrolls. ⌘/Ctrl-Enter submits
// (2026-08-26); every other Enter — plain, Shift, Option — keeps the browser's native newline, with a
// no-op fallback for Chromium's macOS Option-Enter quirk. Escape BLURS
// (climbs out — the next Esc, at rest, unwinds a drawer via
// App's window handler). Keyboard handling is entirely LOCAL: the focus machine that used to
// arbitrate boundary keys was deleted with the mouse-only sidebar. `surface` remains only as a
// data- tag the e2e tests target a surface's textarea by.
// Upload a dropped/pasted/picked file and return its server-side absolute path, or why it failed. The path goes
// INTO the message text: workers open it with their Read/file tool; the chat renders images via /local-image and
// non-image files as an openable chip. The shared extension allowlist (images, docs/text/code, office,
// data and archive formats) is enforced server-side too — the /attach route is the trust gate. A file larger
// than one piece goes up in pieces (lib/attachmentUpload.ts).
//
// The project an upload is FOR, resolved once when the files are taken, before any is read. `apiBase()`
// answers for whatever the address bar says at the instant it is called, and a batch takes long enough for
// the operator to switch projects: the files after the switch then landed in the state directory of a project
// the message was never going to, while the message itself went to the thread they started from. Anything
// read across an await has to be captured on THIS side of it. On the Console the page names no project, so the
// composer's own scope does (lib/projectScope.tsx).
function uploadBase(project: string | undefined): string {
  return project ? projectApiBase(project) : apiBase()
}

// A staged context reference in the prose is the literal `@guide.md:3` token the ⌘I flow splices in
// at the caret (lib/composerContext.ts) — the chip's own label, so the text reads as the chip. The
// BACKDROP below paints the pill behind each staged token; the token itself is ordinary textarea
// text, which is what lets it sit at ANY position in the prose, wrap with it, and be edited like
// text (the previous chips-in-an-overlay system could only open the first line, which put every
// reference at the box's start regardless of the caret — maintainer 2026-09-02;
// a numbered `[^1]` in between read as plumbing — 2026-09-03).

// THE PHONE LAYOUTS (below the 700px breakpoint; the caller decides, with useIsMobile). Same draft,
// same attachment intake, same keyboard rules, same send — only the shell around the textarea differs.
//
//   "bar"  — a bottom bar. At rest it is ONE row, and focus or text opens it into a box whose second row
//            carries the + (attach), the caller's `tools` (the model chip) and Send. A THREAD's row is one
//            shape ending in a caret (PhoneBarControls, 2026-12-22): the reply field while the agent works,
//            and otherwise the caller's own row (`override`), a white button and its caret. The + is in the
//            open box alone there: a file goes with words. A bar with no caret (a sub-agent's steer, taking
//            over a session) keeps the row it had until then: a round +, a pill field and a round ↑.
//   "page" — the new-thread page: the textarea fills the space it is given, and the tool row (+ and
//            `tools`) sits under it. The page's own header carries the send.
//
// Both ride the software keyboard: a spacer under the bar, sized by useKeyboardInset, lifts it onto
// the keyboard while the panel above shrinks.
//
// Both + buttons open the ATTACH TRAY (PhoneAttachTray.tsx) in that spacer's place, at the keyboard's
// height (or its rows', where they need more), rather than iOS's file menu: the keyboard goes down behind
// the tray and the tool row stays where it was (lib/attachTray.ts). While the tray is open the + turns into an ×
// that closes it; a tap on the prompt brings the keyboard back, and the tray keeps the slot until the keyboard
// has filled it.
//
// What each layout draws under its tool row with no tray and no keyboard, less what it keeps over the tray:
// the page pads the home indicator's inset and drops it for the tray, and the bar pads max(10px, inset) and
// keeps 10px over the tray (the `slot > 0` padding below). The tray rises from this and falls back to it.
const PAGE_CLOSED_GAP = "env(safe-area-inset-bottom)"
const BAR_CLOSED_GAP = "max(0px, env(safe-area-inset-bottom) - 10px)"

// The × can close a tray from the start of its rise. Yielding still holds the slot, but shows the +.
const isTrayOpen = (state: AttachTrayState) => state === "open" || state === "rising"

// Even icons in even buttons: Chrome paints a 17px SVG in a 36px disc half a pixel low and right,
// including the turned +. The same goes for 19px in the resting bar's 42px disc.
const phoneIconSize = (compact: boolean) => compact ? 18 : 20

export interface PhoneBarApi {
  /** Switch the bar back to the prompt and focus it (opens the keyboard: call it from a tap). */
  editReply: () => void
  /** The bar's caret, for the end of the row's own button (PhoneSplitButton). */
  caret?: ReactNode
}

export type PhoneComposerLayout =
  | {
      layout: "bar"
      tools?: ReactNode
      // THE CARET that ends a thread's bar in every state (PhoneBarControls PhoneBarCaret): on the resting row's
      // button or field, and on the open box's Send. The caller owns what it opens, so a sheet stays up while
      // the bar under it goes from one state to the other.
      caret?: (at: "button" | "field" | "box", armed: boolean) => ReactNode
      // Send's word beside that caret: how the message goes out while the agent works (SendSplitButton).
      sendWord?: string
      // Keep the box open with no words and no focus: its caret's sheet is up over it, or something else is
      // waiting for its Send.
      heldOpen?: boolean
      // THE ROW THAT IS NOT A PROMPT. When set, the resting bar renders this INSTEAD of its field: the thread's
      // verb at rest, its open questions' Answer, an approval's pills. The textarea stays mounted (hidden),
      // so `editReply` can focus it inside the same tap and iOS still raises the keyboard; once the
      // field has focus or text, the ordinary prompt row returns, and the override comes back when it
      // is empty and blurred again.
      override?: (api: PhoneBarApi) => ReactNode
      // A sheet is editing this bar's draft. Hold the layout, not the text: Send and an upload finishing
      // under the sheet must still read the latest draft.
      draftHeld?: boolean
      // Long-press (≈500ms) on Send. Only passed where interrupt-and-send is allowed
      // (canInterruptAndSend); without it a long press is an ordinary send.
      onLongPressSend?: () => void
      // Something to send besides the words: an answer staged on a card, a tick, a passage comment waiting under
      // the box. It arms Send as words do (the desktop box's `staged`), so each can be sent alone.
      armed?: boolean
    }
  | { layout: "page"; tools?: ReactNode }

const LONG_PRESS_MS = 500

// The phone's keyboard as last measured, for the attach tray's height. One for the page, not one per
// composer: it is the device's keyboard, so the reply bar can use what the new-thread page measured.
let keyboardLatch: KeyboardLatch | null = null

// What a tap outside the composer is measured against, to close the attach tray (below): the Radix layer it
// lands in, and the child of <body> holding it. A portal (the model sheet, its scrim) is a body child of its own.
const TRAY_LAYER = "[role=dialog],[role=alertdialog],[data-radix-popper-content-wrapper]"
function topLevelOf(el: Element): Element {
  let node = el
  while (node.parentElement && node.parentElement !== document.body) node = node.parentElement
  return node
}

// HOLDING THE BAR OPEN. The open box's toolbar is only there while the field has focus or text — but a
// control in it that opens a sheet (the model chip) closes the keyboard first, which blurs an empty
// field, which would unmount the toolbar and the sheet it just opened along with it. A toolbar control
// calls `hold(true)` for as long as its sheet is up, and the bar stays open until it lets go.
export const PhoneBarHoldContext = createContext<((held: boolean) => void) | null>(null)

// THE THREAD PROMPT BOX'S SEND — passed by ThreadComposerBox, absent on the dispatch composer (which
// keeps the ↑ square: it starts a thread, and has nothing to steer or queue behind). With it the rail's
// Send is the split button (SendSplitButton), and the box can send with NO text of its own: `staged`
// counts the answers waiting on the question cards around it, which this same send carries.
export interface ComposerSendControl {
  mode: SendMode
  onMode: (mode: SendMode) => void
  /** There is something to queue behind (a turn in flight, or messages already queued) — the only time
   *  the menu's two rows differ. */
  running: boolean
  staged: number
  /** The agent can read a message inside a running turn; absent means it can. */
  steerable?: boolean
}

// THE BOX'S GLYPHS, AS ELEMENTS MADE ONCE. The Composer renders on every keystroke, and an element it
// builds in its own render is a new one each time, so React re-renders the icon under it: the ↑, the +
// and the paperclip each rendered once a character (composerKeystrokeBudget.e2e.test.ts). The same
// element every time is skipped. Keyed by what varies between them, the size and the spin.
const GLYPH = {
  paperclip: <Paperclip {...PAPERCLIP_GLYPH} />,
  paperclipUploading: <Loader2 {...PAPERCLIP_GLYPH} className="animate-spin" />,
  mic: <Mic {...MIC_GLYPH} />,
  micStarting: <Loader2 {...MIC_GLYPH} className="animate-spin" />,
  send: <ArrowUp size={14} strokeWidth={2.5} />,
  sendBusy: <Loader2 size={14} strokeWidth={2.5} className="animate-spin" />,
} as const
// The phone bar's + and ↑, whose glyphs follow the tray and the press: memos on what they draw, so a
// keystroke that changes none of it leaves them alone.
const PhoneAttachGlyph = memo(function PhoneAttachGlyph({ compact, spinning, tray }: { compact: boolean; spinning: boolean; tray: AttachTrayState }) {
  const trayOpen = isTrayOpen(tray)
  return spinning
    ? <Loader2 size={phoneIconSize(compact)} strokeWidth={2.2} className="animate-spin" />
    : <Plus size={phoneIconSize(compact)} strokeWidth={2.2} className={`transition-transform duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${trayOpen ? "rotate-45 starting:rotate-0" : tray === "leaving" ? "starting:rotate-45" : ""}`} />
})
const PhoneSendGlyph = memo(function PhoneSendGlyph({ compact, busy }: { compact: boolean; busy: boolean }) {
  return busy ? <Loader2 size={phoneIconSize(compact)} strokeWidth={2.4} className="animate-spin" /> : <ArrowUp size={phoneIconSize(compact)} strokeWidth={2.4} />
})

// Auto-grow: snap to the content height clamped at maxHeight, measured without the transcript above seeing
// the box collapse (lib/textareaHeight).
function snapHeight(el: HTMLTextAreaElement, maxHeight: number): void {
  fitTextareaHeight(el, (collapsed) => Math.min(collapsed.scrollHeight, maxHeight))
}

// WHERE THE WORDS LIVE. A box whose words are a draft (lib/drafts.ts) names its key and passes no `value`:
// it reads and writes the draft itself, so a keystroke renders this box and nothing around it. The box's
// surface (a thread's prompt box, the new-thread form) re-rendered on every character until 2026-12-18,
// and with it every control it hands in (the model picker, the Goal, the sheets), because the draft flowed
// through it as a prop: about fifteen components a keystroke on a phone and a hundred on a desktop.
// The caller reads the words when it needs them, at send, with `draftStore.get(key)`.
// A box with no draft behind it (a sub-agent's steer) is controlled by its caller as before.
type ComposerText =
  | { value: string; onChange: (v: string) => void; draftKey?: string }
  | { value?: undefined; onChange?: undefined; draftKey: string }

// The key a controlled box subscribes to instead of a draft of its own: no box writes it, so it never moves.
const NO_DRAFT = "composer:controlled"

export function Composer({
  value: valueProp,
  onChange: onChangeProp,
  onSubmit,
  surface,
  placeholder,
  id,
  minHeight: minHeightProp,
  maxHeight = 157,
  autoFocus,
  busy,
  lead,
  footer,
  railLead,
  contextTokens,
  slashSuggest,
  onInterruptSubmit,
  onEmptyEnter,
  send,
  phone,
  onUploadingChange,
  fileDrop,
  fileIntake,
  draftKey,
  onWrite,
}: ComposerText & {
  /** The person put something in the box: typed, dictated, pasted or attached. Not a draft arriving from
   *  another device, and not a send emptying it. */
  onWrite?: () => void
  onSubmit: () => void
  // Pure data- tag on the textarea, which the e2e tests target a surface's input by. No focus registry
  // behind it anymore.
  surface: string
  placeholder?: string
  id?: string
  minHeight?: number
  maxHeight?: number
  autoFocus?: boolean
  // While busy the textarea is locked and the send button spins — used for the New-thread dispatch
  // round-trip so the composer commits instantly instead of sitting live during the spawn.
  busy?: boolean
  // A control INLINE at the start of the text's first line (the Console's project chip: where the prompt goes).
  // The text's first line is indented by its measured width, so the placeholder and the typed prose follow it
  // on that line and wrap back to the box's left edge under it. Desktop layouts only; a phone layout places its
  // own controls.
  lead?: React.ReactNode
  // Rendered INSIDE the box along its bottom edge (the dispatch form's inline mode/model/effort
  // readouts). The textarea auto-grows above it; the footer strip is always reserved.
  footer?: React.ReactNode
  // STAGED CONTEXT — the `@` tokens the ⌘I flow has staged on this thread. Drives the backdrop pill
  // behind each staged token in the prose (an unstaged `@thing` the user happened to type stays
  // plain text) and the atomic Backspace that deletes a whole token. The pill IS the chip: there is
  // no roster of chips anywhere else in the box — a legend row along the bottom edge was tried and
  // cut (maintainer 2026-09-03), so
  // removing a reference is deleting its text. Order-irrelevant; empty/omitted disables both.
  contextTokens?: string[]
  // A control at the rail's LEFT end, beyond the paperclip — the thread composer's Goal
  // (ThreadComposerBox). It owns its own popover; this component only places it.
  railLead?: React.ReactNode
  // SKILLS TYPEAHEAD. When set, a draft that is exactly one `/`-led token opens a suggestion menu of
  // the invocable skills above the box (fetched lazily, once per function, on the first trigger). The
  // list is whatever the agent's own harness reports — the caller owns sourcing entirely; this
  // component only renders and completes. Omitted, the whole affordance is inert.
  //
  // A NEW FUNCTION MEANS A NEW LIST: the next `/` asks it again. So a caller memoizes it on what the
  // list depends on (a thread's box on its slug, the new-thread box on its project and agent), and an
  // inline arrow would re-ask on every render of the caller.
  slashSuggest?: () => Promise<ThreadSkill[]>
  // INTERRUPT AND SEND — what the FORCED chord (⌘/Ctrl-Enter) does while the thread's worker is
  // mid-turn AND its runtime can be preempted; the caller owns that policy entirely. When it is not
  // set, the same chord is an ordinary send, so ⌘-Enter never goes dead (three Enter keys everywhere:
  // Enter sends, Shift/Option-Enter newlines, ⌘/Ctrl-Enter forces — maintainer 2026-08-26).
  //
  // KEYBOARD ONLY — there is deliberately no button here. It used to render a ⚡ in the rail, and the
  // bolt was the wrong picture of the thing (maintainer, 2026-08-03). Preempting is now offered where the
  // waiting messages actually ARE: one Send now under the queued run (ChatView QueuedSendNow), which
  // needs no message payload because the send is already in the provider's queue. The shortcut stays
  // because it is a real send path with muscle memory behind it — only the picture was wrong. With the
  // box EMPTY the same chord presses that Send now (lib/sendNowKey), so ⌘⏎ always means "send now".
  onInterruptSubmit?: () => void
  // A plain Enter in the box with NOTHING to send: the thread's recommended rest verb, Mark as done or
  // Snooze (ThreadComposerBox, lib/sendScope RecommendedActionHandle). Set only while one is drawn.
  onEmptyEnter?: () => void
  // See ComposerSendControl. Desktop layouts only; the phone bar keeps its own primary button.
  send?: ComposerSendControl
  // A phone layout (see PhoneComposerLayout). Absent everywhere above the phone breakpoint.
  phone?: PhoneComposerLayout
  // For a surface whose send lives OUTSIDE this box (the phone's new-thread page puts Start in its
  // header): an upload in flight must hold that send too, as it holds Enter and ↑ here.
  onUploadingChange?: (uploading: boolean) => void
  // THE SURFACE IS THE DROP ZONE. A thread's surface — its pane, drawer or full-screen page —
  // takes a file dropped anywhere on it (ThreadSurface, lib/fileDrop), so this box binds no drop handlers
  // of its own there: it draws its drop hint while `over` and registers its intake on `intake`. Absent
  // (a box that is not a thread's: the dispatch form, a sub-agent's steer), the box itself is the zone.
  fileDrop?: SurfaceFileDrop
  // FILES HANDED TO THE BOX FROM OUTSIDE IT, where the box stays its own drop zone: the phone's new-thread
  // page, opened with a picture already picked (store.ts newThreadIntake, PhoneNewThreadSheet). Files given
  // before the box mounted are held and arrive as it does.
  fileIntake?: FileIntakeHandle
  // KEEP THE CARET WITH THE DRAFT (lib/composerSelection.ts): the key `value` is kept under (lib/drafts.ts).
  // The box keeps its selection under it too, and a box mounting over a kept draft takes it back, scrolled
  // into view. Every box whose draft outlives it passes one; without one the caret still opens at the end.
  // Without a `value`, it is also where the box reads and writes its words (ComposerText above).
}) {
  const [draftValue, setDraftValue] = useDraft(valueProp === undefined ? draftKey ?? NO_DRAFT : NO_DRAFT)
  const value = valueProp ?? draftValue
  const commit = onChangeProp ?? setDraftValue
  const onChange = (next: string) => {
    commit(next)
    if (next) onWrite?.()
  }
  // ONE LINE OF TEXT, by default. Over a footer row that is 10px above the line, the 21px line and 8px below
  // it, so the line and the row stand apart by about what stands above the line (lib/iconRhythm.ts, the prompt
  // box's bottom row). It was 44px there, with 12px under the line; those 4px and the 5px the footer row gave
  // back are the extra space the maintainer read on 2026-11-07.
  const minHeight = minHeightProp ?? (footer ? 40 : 44)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const contextRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  // The files of the upload in flight, drawn as tiles where they will land (PendingAttachmentChip).
  const [pending, setPending] = useState<PendingAttachment[]>([])
  // The phone's attach tray (lib/attachTray.ts), declared up here because the intake below reads it. The ref
  // is for callbacks that outlive their render: the upload's refocus, the prompt's focus handler.
  const [tray, setTray] = useState<AttachTrayState>("closed")
  const trayStateRef = useRef(tray)
  trayStateRef.current = tray
  // The project an attachment is uploaded to, on the Console (undefined on a project's page).
  const project = useProjectScope()
  // Read when a file is taken, not subscribed to: the launcher's answer only decides how its bytes are sent. The
  // context, not useQueryClient, so a fixture that mounts the box with no client still renders (and sends JSON).
  const queryClient = useContext(QueryClientContext)

  // Attachment paths live INSIDE the draft `value` (trailing lines) so submit, draft persistence, and
  // the worker/transcript pipeline stay untouched — but the box PRESENTS them as chips, not raw path
  // text. Split the value into the prose the textarea shows and the trailing attachment paths shown as
  // chips; recombine on every edit so the parent's `value` remains "prose + trailing paths" exactly.
  const split = useMemo(() => splitComposerValue(value), [value])
  const prose = split.prose
  // One array while only the prose moves, so a keystroke re-renders none of the tiles (AttachmentChip is a
  // memo, and its handlers below keep one identity).
  const attachmentsKey = split.attachments.map((a) => `${a.kind} ${a.path}`).join("\n")
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is what the array's contents are
  const attachments = useMemo(() => split.attachments, [attachmentsKey])
  const attachmentPaths = attachments.map((a) => a.path)
  // Latest committed value, readable from an async callback that outlived its render. `takeFiles`
  // awaits the upload, so by the time it commits, `value`/`prose`/`attachmentPaths` in its closure may
  // be stale (the user typed, or another intake landed); it re-derives from this ref instead.
  const valueRef = useRef(value)
  valueRef.current = value
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const projectRef = useRef(project)
  projectRef.current = project
  // A tile's two taps, read against the draft as it is when tapped. The picture viewer's Remove
  // (previewAttachment) runs after the render that opened the viewer, so it too reads the draft as it is
  // now and drops just that path.
  const chipHandlers = useMemo(() => {
    const removePath = (path: string) => {
      const latest = splitComposerValue(valueRef.current)
      const paths = latest.attachments.map((a) => a.path)
      const at = paths.indexOf(path)
      if (at < 0) return
      paths.splice(at, 1)
      onChangeRef.current(joinComposerValue(latest.prose, paths))
    }
    const latestAttachments = () => splitComposerValue(valueRef.current).attachments
    return {
      open: (index: number) => previewAttachment(latestAttachments(), index, removePath, projectRef.current),
      remove: (index: number) => {
        const latest = splitComposerValue(valueRef.current)
        onChangeRef.current(joinComposerValue(latest.prose, latest.attachments.map((a) => a.path).filter((_, j) => j !== index)))
      },
    }
  }, [])
  // Synchronous in-box edits funnel through here: the textarea edits prose (paths unchanged); a tile's
  // removal (chipHandlers) edits the path list (prose unchanged). Either way the parent gets the rejoined value.
  const setProse = (nextProse: string) => onChange(joinComposerValue(nextProse, attachmentPaths))

  // Attachment intake: drag-and-drop, paste, or the paperclip file picker. Each allowed file's absolute
  // path (returned by /attach) is appended to the message on its own line — images render as inline
  // blocks in the transcript, non-image docs as an openable chip, and the worker opens either with its
  // Read/file tool. An allowed file is any image by MIME (a pasted screenshot often has an empty/generic
  // name — the MIME check preserves the original image-paste behavior) OR any allowlisted file by name
  // (everything the picker's `accept` surfaces). The /attach route re-validates as the trust gate.
  async function takeFiles(files: FileList | File[] | null) {
    if (!files) return
    // Serialize intake: the paperclip button is disabled while uploading, but drop/paste are not, so a
    // second batch could race the first and clobber it (both commit against the same pre-upload base).
    // Reject the concurrent batch with feedback instead — uploads are quick; the user can re-drop.
    if (uploading) {
      showToast("An upload is already in progress — try again in a moment")
      return
    }
    // Effective upload name: the file's real name, else — for a nameless image paste — one derived
    // from its actual MIME subtype. The old blanket `"pasted.png"` fallback stored a TIFF/JPEG paste
    // as lying .png bytes (broken thumbnail, misled worker Read). The name then goes through the SAME
    // shared allowlist the server enforces, so nothing uploads only to 400, and every rejection gets
    // a toast instead of the old silent drop (dropping an unsupported file or image did nothing).
    const named = [...files].map((f) => {
      const sub = f.type.startsWith("image/") ? f.type.slice("image/".length).toLowerCase() : ""
      const ext = sub === "jpeg" ? "jpg" : sub === "svg+xml" ? "svg" : sub
      return { file: f, name: f.name || (ext ? `pasted.${ext}` : "") }
    })
    const typed = named.filter(({ name }) => {
      if (isAllowedAttachmentName(name)) return true
      showToast(`${name || "File"}: unsupported file type`)
      return false
    })
    if (!typed.length) return
    // Reject an oversized file up front with a clear message (the server would 400 anyway — surface it
    // instead of silently dropping). MB is base-10 to match how the OS reports file sizes; floor, so
    // the stated max is never larger than what the server actually accepts.
    const allowed = typed.filter(({ file, name }) => {
      if (file.size > ATTACHMENT_MAX_BYTES) {
        showToast(`${name} is too large (max ${Math.floor(ATTACHMENT_MAX_BYTES / 1e6)} MB)`)
        return false
      }
      return true
    })
    if (!allowed.length) return
    // Snapshot the draft at intake: if it is non-empty now but EMPTY when the upload lands, the
    // message was sent (or the draft deliberately cleared) mid-upload — committing the path then
    // would plant an orphan chip that silently rides along with the user's NEXT, unrelated message.
    // Discard with a toast instead. (Enter/Send inside this box are gated on `uploading`, but a
    // surface can still clear the draft externally — a question card's own Enter, which sends this box.)
    // Best-effort heuristic, not airtight: typing NEW text after such an external clear makes the
    // draft non-empty again before the upload lands, and the path then joins that newer draft.
    const baseValue = valueRef.current
    setUploading(true)
    // EVERY FILE IS DRAWN THE MOMENT IT IS TAKEN, where its tile will land, and each says where it is: waiting
    // its turn, going up, or landed. Until 2026-12-14 a batch drew nothing but the spinning paperclip until its
    // last file landed, so twenty pictures through the relay were a long wait with nothing to look at.
    // The files themselves go up a few at a time (lib/attachmentUpload.ts uploadAttachments).
    const batch = Date.now()
    const keys = allowed.map((_, i) => `${batch}-${i}`)
    setPending(allowed.map(({ file, name }, i) => ({ key: keys[i]!, file, name, stage: "waiting" })))
    const setStage = (index: number, stage: PendingAttachment["stage"]) =>
      setPending((now) => now.map((p) => (p.key === keys[index] ? { ...p, stage } : p)))
    const paths: string[] = []
    try {
      const base = uploadBase(project)
      const binary = takesBinaryUploads(queryClient?.getQueryData<FrizzSupervisorStatus | null>(SUPERVISOR_STATUS_KEY))
      const failed: { name: string; error: string }[] = []
      const results = await uploadAttachments(allowed, ({ file, name }, send) => uploadAttachment(file, name, base, send, binary), {
        onStart: (i) => setStage(i, "sending"),
        onSettled: (i, result) => {
          if ("path" in result) return setStage(i, "landed")
          // The type allowlist and the size cap already ran above, so a refusal here is the board's or the
          // network's, and its reason is the one clue the person has: say it rather than leave them guessing.
          // Its tile goes with the toast, not when the batch ends, and the toast names every file of the batch
          // that failed so far: one toast replaces the last, so three failing together named only the third.
          failed.push({ name: allowed[i]!.name, error: result.error })
          showToast(attachFailure(failed))
          setPending((now) => now.filter((p) => p.key !== keys[i]))
        },
      })
      results.forEach((result, i) => {
        if (!("path" in result)) return
        // The tile draws a picture from this file, not from the board (lib/uploadedFiles.ts), whenever the draft
        // will draw it as one.
        const { file, name } = allowed[i]!
        if (composerAttachmentKind(name) === "image") rememberUploadedFile(result.path, file)
        paths.push(result.path)
      })
    } finally {
      setUploading(false)
      setPending([])
    }
    // Focus goes back to the prompt after an upload — except under the phone's attach tray, which stays up
    // after a pick: a focused prompt would hand the tray's slot back to a keyboard iOS does not raise for a
    // focus nobody tapped for, and the next pick would be a tap further away.
    const refocus = () => requestAnimationFrame(() => {
      if (trayStateRef.current === "closed") taRef.current?.focus()
    })
    if (paths.length && baseValue !== "" && valueRef.current === "") {
      showToast("Attachment discarded — the message was sent before the upload finished")
      refocus()
      return
    }
    // Commit against the LATEST value (valueRef), not this callback's render-time closure — the user
    // may have typed, or a prior intake committed, while the upload was in flight. Re-derive prose +
    // existing paths from the freshest value and append this batch, so nothing typed/attached mid-upload
    // is clobbered. The paperclip picker (and, on some browsers, drop/paste) pull focus off the textarea;
    // restore it after the async upload settles so the user can keep typing without re-clicking the box.
    if (paths.length) {
      const latest = splitComposerValue(valueRef.current)
      onChange(joinComposerValue(latest.prose, [...latest.attachments.map((a) => a.path), ...paths]))
    }
    refocus()
  }

  // Drag-and-drop intake: the box's own zone, or the surface's (see `fileDrop`). The surface reaches
  // `takeFiles` through its handle, by a ref, because the function closes over this render's draft.
  const ownDrop = useFileDropZone((files) => void takeFiles(files))
  const dragging = fileDrop ? fileDrop.over : ownDrop.over
  const takeFilesRef = useRef(takeFiles)
  takeFilesRef.current = takeFiles
  const intake = fileDrop?.intake ?? fileIntake
  useEffect(() => {
    if (!intake) return
    intake.set((files) => void takeFilesRef.current(files))
    return () => intake.set(null)
  }, [intake])

  // THE LEAD'S INDENT: the text's first line starts LEAD_GAP past the lead's right edge. Measured, not set,
  // because the lead is a project's name, and re-measured when it changes width (another project picked).
  const leadRef = useRef<HTMLDivElement>(null)
  const [leadIndent, setLeadIndent] = useState(0)
  const hasLead = Boolean(lead)
  useLayoutEffect(() => {
    const el = leadRef.current
    if (!el) {
      setLeadIndent(0)
      return
    }
    const measure = () => setLeadIndent(PROMPT_ROW_INSET + Math.ceil(el.getBoundingClientRect().width) + LEAD_GAP - PROMPT_TEXT_LEFT)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasLead])

  // Auto-grow on every value change: one measurement, in the commit that changed the text. Each
  // `snapHeight` forces a synchronous layout, so a keystroke pays for exactly one.
  const footerPresent = Boolean(footer)
  // The phone page, the phone bar and the desktop box each render their OWN textarea, so a switch between
  // them is a new element to size and to observe. No caller switches one box today; keying on it keeps the
  // rechecks below, which bind the element once, from watching a detached one if one ever does.
  const layoutVariant = phone?.layout ?? "desktop"
  // Freeze both sources of draft-driven movement: opening the box and fitting it to the text. A bar
  // already open on a draft stays at that height. On release, fit the live text before the next paint.
  const [focused, setFocused] = useState(false)
  const [held, setHeld] = useState(false)
  // The model sheet and attach tray hold the toolbar open even when the field has let go of focus. The tray
  // until it starts to fall: an empty bar folds in the same change of layout that the fall starts with
  // (PhoneAttachTray), and its single row rides the tray down. Until 2026-12-18 it folded once the fall had
  // landed, a second change of layout that dropped the bar and the transcript above it by the toolbar's
  // height in one frame.
  const heldOpen = phone?.layout === "bar" && phone.heldOpen === true
  const interacting = focused || held || heldOpen || (tray !== "closed" && tray !== "leaving")
  const draftHeld = phone?.layout === "bar" && !!phone.draftHeld && !interacting
  const hasContent = value.trim().length > 0
  const drafted = hasContent || attachments.length > 0 || pending.length > 0
  const [heldExpansion, setHeldExpansion] = useState<boolean | null>(null)
  if (draftHeld && heldExpansion === null) setHeldExpansion(drafted)
  if (!draftHeld && heldExpansion !== null) setHeldExpansion(null)
  const expanded = phone?.layout === "bar" && (interacting || (heldExpansion ?? drafted))
  // The resting pill is fixed-height. Never fit its hidden field to the width left under an override:
  // that height would flash for a frame on focus, until ResizeObserver caught up.
  const autoGrow = phone?.layout !== "bar" || (expanded && !draftHeld)
  useLayoutEffect(() => {
    const el = taRef.current
    if (el && autoGrow) snapHeight(el, maxHeight)
  }, [value, maxHeight, footerPresent, leadIndent, layoutVariant, autoGrow])
  // After the height above, so the caret's line is measured in the box's own height.
  const keptSelection = useKeptSelection(taRef, draftKey)

  // The rechecks, set up once rather than per keystroke. A first layout pass can precede font
  // settlement or a narrow drawer's final width, leaving scrollHeight stale and the last wrapped line
  // hidden beneath the in-box controls, so measure again on the next frame, when fonts finish loading,
  // and when the width changes. These hung off the value effect above until 2026-11-30, which rebuilt a
  // ResizeObserver, a frame and a `fonts.ready` callback for every character typed: three forced
  // layouts per keystroke where one is needed, for a font and a width that had long since settled.
  useLayoutEffect(() => {
    if (!autoGrow) return
    let active = true
    const resize = () => {
      const el = taRef.current
      if (!el || !active) return
      snapHeight(el, maxHeight)
    }
    const frame = requestAnimationFrame(resize)
    const fonts = document.fonts
    void fonts?.ready.then(resize)
    // A face that loads later (a fallback for a script or an emoji first typed now) changes the metrics too.
    fonts?.addEventListener?.("loadingdone", resize)
    const el = taRef.current
    let width = el?.clientWidth ?? 0
    // A responsive drawer can rewrap a preserved draft without changing its value. Observe width
    // only (not height, which this effect itself owns) and recompute from the new scrollHeight.
    let resizeFrame: number | undefined
    const observer = el ? new ResizeObserver(([entry]) => {
      const nextWidth = Math.round(entry.contentRect.width)
      if (nextWidth === width) return
      width = nextWidth
      // Writing `height` while ResizeObserver is delivering causes Chromium's loop warning. Run the
      // measurement in the next frame: the composer still tracks a drawer rewrap, without a browser
      // console error for every narrow-width resize.
      if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
      resizeFrame = requestAnimationFrame(resize)
    }) : undefined
    if (el) observer?.observe(el)
    return () => {
      active = false
      cancelAnimationFrame(frame)
      if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
      fonts?.removeEventListener?.("loadingdone", resize)
      observer?.disconnect()
    }
    // Footer PRESENCE (not node identity) is the layout signal: it flips the textarea's bottom
    // padding class. Some call sites rebuild the footer JSX every parent render (each board tick on
    // an open thread), and depending on the node itself tore down and rebuilt the ResizeObserver +
    // fonts.ready hook on every one of those renders for zero layout change.
  }, [maxHeight, footerPresent, leadIndent, layoutVariant, autoGrow])

  // THE TOKEN BACKDROP: a metrics-identical mirror of the prose, absolutely positioned behind the
  // (transparent-backgrounded) textarea, in which everything renders as TRANSPARENT text except that
  // each staged `@` token gets a pill background. Because the mirror carries the same font,
  // padding, line height and wrapping as the textarea, the pill lands exactly under the token
  // wherever it sits — any line, any wrap — which is the whole trick: the pill is paint, the token is
  // text, and the textarea keeps owning editing, caret and selection. The pill decorations are
  // strictly zero-layout (background, box-shadow ring, and `-mx`/`px` pairs that cancel) so the
  // mirror's advance widths can never drift from the textarea's.
  const stagedTokens = useMemo(() => contextTokens ?? [], [contextTokens])
  const backdropSegments = useMemo(() => {
    if (stagedTokens.length === 0) return null
    const runs = splitProseByTokens(prose, stagedTokens)
    if (!runs.some((run) => run.token)) return null
    return runs.map((run, i) =>
      run.token ? (
        // The vertical pad is free (vertical padding on an inline box never moves layout); the
        // horizontal pad is bought back by the negative margin so the advance width is untouched.
        <span key={i} className="rounded bg-panel-2 py-0.5 -mx-0.5 px-0.5 inset-ring inset-ring-border">
          {run.text}
        </span>
      ) : (
        run.text
      ),
    )
  }, [prose, stagedTokens])

  // The mirror rides the textarea's own scroll position (a textarea at maxHeight scrolls its
  // content; the backdrop must pan with it or the pills detach from their tokens). So does the lead, which
  // stands on the first line and leaves the box's top edge with it.
  const syncContextScroll = () => {
    const el = taRef.current
    const backdrop = contextRef.current
    if (el && backdrop) backdrop.scrollTop = el.scrollTop
    if (el && leadRef.current) leadRef.current.style.transform = el.scrollTop ? `translateY(${-el.scrollTop}px)` : ""
  }
  useLayoutEffect(syncContextScroll)

  // The browser BLURS a focused element the instant it becomes `disabled`, so every `busy` window
  // evicts the caret and the user must re-click the box to keep typing. A focusout whose target is
  // ALREADY disabled is exactly that eviction and nothing else (a user-initiated blur always fires
  // while the element is still enabled), so it is the precise signal for taking focus back once the
  // box unlocks — and it is why a surface that deliberately blurs on send (one that leaves the page as
  // it sends) is honored rather than fought: that blur lands while still enabled and never arms this.
  // The listener must be NATIVE: React does not dispatch synthetic events for disabled form controls,
  // so `onBlur` never sees this one (verified in a real browser — the synthetic handler stays silent
  // while the native focusout fires with disabled=true). Note `busy` is not only the send round-trip:
  // it also tracks board-derived control state, so this can fire on a lock the user never initiated.
  const evictedRef = useRef(false)
  useEffect(() => {
    const el = taRef.current
    if (!el) return
    const onFocusOut = () => { evictedRef.current = el.disabled }
    el.addEventListener("focusout", onFocusOut)
    return () => el.removeEventListener("focusout", onFocusOut)
  }, [])
  useEffect(() => {
    if (busy || !evictedRef.current) return
    evictedRef.current = false
    // Restore only INTO THE VACUUM the eviction left — never steal focus back from somewhere the user
    // deliberately moved while the box was locked. The vacuum is <body> when the composer sits on the
    // page, but inside a modal drawer Radix's focus scope catches the eviction on the dialog container
    // instead; both are ANCESTORS of the box, which is exactly what a deliberate destination is not.
    const el = taRef.current
    const active = document.activeElement
    // preventScroll: this restore can land seconds after the send (a dispatch waits out session
    // startup), by which time the user may have scrolled far away — taking focus back must not yank
    // the page with it.
    if (el && (!active || active.contains(el))) el.focus({ preventScroll: true })
  }, [busy])

  // THE SKILLS TYPEAHEAD (SlashTypeahead.tsx): the `/` menu on the token at the caret.
  // The phone's page layout anchors the menu at the token's line (PageLineAnchor below) and opens it
  // under that line; every other layout hangs it above the box.
  const slash = useSlashTypeahead({
    text: prose,
    setText: setProse,
    textareaRef: taRef,
    suggest: slashSuggest,
    active: focused,
    ...(phone?.layout === "page" ? { place: BELOW_LINE } : {}),
  })

  // DICTATION (lib/dictation.ts): the microphone beside Send, on the desktop layout only — a phone's
  // keyboard carries its own. It writes into the prose at the caret (or at the end, when the box was
  // not focused), and any edit that is not its own ends it: typing, sending, Escape.
  const { dictation: dictationEnabled } = useSnapshot(prefs)
  const dictation = useDictation({
    read: () => {
      const el = taRef.current
      const current = el?.value ?? prose
      const focused = el !== null && document.activeElement === el
      return { prose: current, start: focused ? el.selectionStart : current.length, end: focused ? el.selectionEnd : current.length }
    },
    write: (next, caret) => {
      setProse(next)
      requestAnimationFrame(() => taRef.current?.setSelectionRange(caret, caret))
    },
    enabled: dictationEnabled,
  })
  const micShown = !phone && dictation.state !== "unsupported"
  const submit = () => {
    dictation.cancel()
    onSubmit()
  }

  // Something to send: words in the box, or — on a thread composer — an answer staged on a card or a passage
  // comment waiting under it. The button and the keys read the same one.
  const armed = hasContent || (send?.staged ?? 0) > 0 || (phone?.layout === "bar" && Boolean(phone.armed))
  // Where each rail mark sits, and the padding every text row keeps clear of the absolutely-placed rail.
  const rail = composerRail({ lead: Boolean(railLead), mic: micShown, sendWidth: send && !phone ? (send.steerable === false ? SEND_SOLO_WIDTH : sendSplitWidth(send.mode)) : undefined })
  // On the footer row's inset, or centred on the one line of a box with no footer row.
  const railBottom = footer ? PROMPT_ROW_INSET : PROMPT_ROW_INSET_SINGLE_LINE
  // The rail's split Send (a memo) gets handlers of one identity that call this render's, so a keystroke
  // re-renders it only when what it draws moves: the first character arms it, the rest leave it be.
  const sendLatest = useRef({ submit, canSend: false })
  sendLatest.current = { submit, canSend: armed && !busy && !uploading }
  const sendHandlers = useMemo(() => ({
    onSend: () => sendLatest.current.submit(),
    onSendAndNext: () => sendAndNext(sendLatest.current.canSend, sendLatest.current.submit),
    onMenuClosed: () => taRef.current?.focus({ preventScroll: true }),
  }), [])

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget
    const keyboardEvent = boxKey(e)
    // The open skills menu claims its keys FIRST — Enter accepts rather than sends, Escape closes it
    // rather than blurring (SlashTypeahead.tsx).
    if (slash.onKeyDown(e)) return
    // A staged `@` token deletes as ONE token — the editor convention for a reference the user placed
    // as a unit. Only a bare Backspace with a collapsed caret sitting immediately after a STAGED
    // token (a hand-typed `@thing` is ordinary text); a selection, a modifier, or any other position
    // keeps native editing. The staged item itself is dropped by the caller's token-presence sweep
    // once the token is gone (ThreadComposerBox). The run split is the same one the backdrop uses,
    // so the token that deletes is exactly the one wearing a pill.
    if (e.key === "Backspace" && !e.altKey && !e.ctrlKey && !e.metaKey && stagedTokens.length > 0 && el.selectionStart === el.selectionEnd) {
      const caret = el.selectionStart
      const last = splitProseByTokens(el.value.slice(0, caret), stagedTokens).at(-1)
      if (last?.token) {
        e.preventDefault()
        const start = caret - last.text.length
        setProse(el.value.slice(0, start) + el.value.slice(caret))
        requestAnimationFrame(() => el.setSelectionRange(start, start))
        return
      }
    }
    // `!uploading` closes a confirmed data-loss race: a send while /attach is in flight used to ship
    // the prose WITHOUT the pending attachment, whose path then landed in the cleared composer and
    // silently rode along with the next unrelated message. Typing stays enabled during upload (the
    // commit re-derives from valueRef); only SENDING waits for the attachment to land.
    const canSend = armed && !busy && !uploading
    // ⇧⌘⏎ — send and move on (the one-thread pane). With nothing to send it just moves on.
    if (surface === "chatComposer" && e.key === "Enter" && e.shiftKey && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && paneEnabled()) {
      e.preventDefault()
      e.stopPropagation()
      sendAndNext(canSend, submit)
      return
    }
    // An EMPTY box's Enter presses the recommendation, once per press: a held Enter's repeats would
    // otherwise file the next thread too, and the one after it.
    if (onEmptyEnter && !armed && !busy && !uploading && shouldSubmitComposerEnter(keyboardEvent, true)) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) onEmptyEnter()
      return
    }
    if (shouldSubmitComposerEnter(keyboardEvent, canSend)) {
      // A plain Enter is the ordinary send. Shift/Option-Enter and IME confirmations retain the
      // native textarea behavior, so they cannot accidentally submit or lose their newline. On a touch
      // screen it never gets here: Return is the newline there, and Send is the button.
      e.preventDefault()
      e.stopPropagation()
      submit()
      return
    }
    // ⌘/Ctrl-Enter — the FORCED send. With a worker mid-turn it preempts what the worker is doing so
    // the message is read now instead of when the current command finishes; with nothing to
    // interrupt it is the same send as Enter, so the chord always means "send now". Disjoint by
    // construction from the plain-Enter send above and the Option-Enter newline repair below.
    if (shouldInterruptSubmitComposerEnter(keyboardEvent, canSend)) {
      e.preventDefault()
      e.stopPropagation()
      dictation.cancel()
      ;(onInterruptSubmit ?? onSubmit)()
      return
    }
    // With the box EMPTY the chord is left to bubble: the thread's surface reads it as Send now under
    // the queued messages (lib/sendNowKey). So while the box holds anything it cannot send yet — an
    // upload in flight, a busy runtime — the chord is still the box's, and marked taken here: words typed
    // and a ⌘⏎ must never push the queue through in their place. Marked, not stopped: a surface's own
    // handler still sees it, as it did before Send now had a key.
    if (armed && isForcedSendChord(keyboardEvent)) {
      e.preventDefault()
      return
    }
    if (shouldRestoreOptionEnterNewline(keyboardEvent)) {
      // Do NOT prevent the modifier path: first allow the browser to insert its native newline.
      // Chromium/macOS sometimes leaves the DOM unchanged, so repair only that no-op on the next
      // frame; browsers that did insert keep their value and never take this branch.
      const before = el.value
      const start = el.selectionStart ?? before.length
      const end = el.selectionEnd ?? start
      requestAnimationFrame(() => {
        if (el.value !== before) return
        setProse(before.slice(0, start) + "\n" + before.slice(end))
        requestAnimationFrame(() => el.setSelectionRange(start + 1, start + 1))
      })
    }
    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
      // While dictating, the first Escape only stops listening — the box keeps focus and the text.
      if (dictation.state === "listening") {
        e.preventDefault()
        e.stopPropagation()
        dictation.cancel()
        return
      }
      // Full screen (the full-screen page, or the pane with its sidebar put away) the key is not ours:
      // Escape there always leaves fullscreen (DrawerStack's
      // `onEscapeAtRest`), and a blur first would make the reader press it twice with nothing visible
      // happening the first time. The draft is persisted, so the drawer or card it lands in shows it.
      // A drawer opened OVER /full is portaled outside this column and still climbs out below.
      if (e.currentTarget.closest("[data-standalone-thread]")) return
      // Climb out: blur the textarea and STOP the event — the same physical keypress must not also
      // reach App's window handler and pop a drawer. The NEXT Esc, at rest, unwinds normally.
      // Mid-IME-composition Esc is the IME's own cancel — leave it to the editor, don't blur.
      // The pane's box climbs out onto its thread's row in the sidebar, where the arrows go on from
      // (lib/arrowNav.ts); every other box lets go of the focus.
      e.preventDefault()
      e.stopPropagation()
      if (!leavePromptBox(el)) el.blur()
    }
    // Arrow keys just move the caret — no boundary semantics (the nav walk they used to drive is gone).
  }

  const suggestMenu = slash.menu

  // ── The phone layouts ────────────────────────────────────────────────────────────────────────────
  // Hooks first and unconditionally, so a window that crosses the breakpoint keeps its hook order.
  const phoneRootRef = useRef<HTMLDivElement>(null)
  const keyboardInset = useKeyboardInset(phoneRootRef, Boolean(phone))
  // For the listeners that close the tray (Escape, a tap outside), which hold an earlier render.
  const keyboardInsetRef = useRef(keyboardInset)
  keyboardInsetRef.current = keyboardInset
  // iOS pans the page to reveal the prompt as the keyboard rises, taking the header off the top; undone
  // while the prompt has the focus, so the inset lifts the bar instead (lib/keyboardInset).
  useUndoKeyboardPan(phoneRootRef, Boolean(phone))
  const pressTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const longPressedRef = useRef(false)
  useEffect(() => () => clearTimeout(pressTimerRef.current), [])
  const onUploadingChangeRef = useRef(onUploadingChange)
  onUploadingChangeRef.current = onUploadingChange
  useEffect(() => { onUploadingChangeRef.current?.(uploading) }, [uploading])

  // THE ATTACH TRAY (lib/attachTray.ts, PhoneAttachTray.tsx). `tray` is declared with the intake, above.
  const trayId = useId()
  const trayRef = useRef<HTMLDivElement>(null)
  // The + in whichever row draws it (the bar's resting row, or a toolbar): one is mounted at a time.
  const attachRef = useRef<HTMLButtonElement>(null)
  const [trayHeight, setTrayHeight] = useState(0)
  // What the tray's rows need (PhoneAttachTray measures it). Kept across openings: the rows do not change.
  const [trayFloor, setTrayFloor] = useState(0)
  const [trayRow, setTrayRow] = useState<AttachTrayRow | null>(null)
  // THE TRAY'S MOTION (PhoneAttachTray has it). Rising and leaving, the composer is laid out as if the tray were
  // closed and the tray hangs under it: the layout changes once, when it is up or as it starts down. It rises
  // only into the space no keyboard holds; over a keyboard it opens at once, in the keyboard's place.
  // The transcript above, read at the tap that moves the tray, before that tap's render changes the layout.
  const trayFollowFrom = useRef<FollowerReading | null>(null)
  // What carries the prompt on the new-thread page: its tool row (the bar's is its root, or the dock it sits in).
  const toolRowRef = useRef<HTMLDivElement>(null)
  const openTray = () => {
    trayFollowFrom.current = readFollower(phoneRootRef.current)
    // The keyboard is still up at the tap, settled, so this is the reading the tray must match. Not while
    // the tray is yielding, though: a keyboard still sliding up would latch a fraction of itself, and the
    // tray already has its height.
    if (tray === "closed") {
      const width = window.innerWidth
      // The keyboard's height, not the inset: a panned viewport hides part of it (lib/attachTray.ts).
      keyboardLatch = latchKeyboard(keyboardLatch, keyboardHeightFrom(keyboardInset, window.visualViewport?.offsetTop ?? 0), width)
      setTrayHeight(attachTrayHeight(keyboardLatch, { width, height: window.innerHeight }))
      setTray(keyboardInset > 0 || prefersReducedMotion() ? "open" : "rising")
    } else setTray(tray === "leaving" ? "rising" : "open")
    // Inside the tap: the prompt lets go and iOS puts the keyboard away, behind the tray this same render
    // draws. The tray takes the focus once it is mounted (below).
    taRef.current?.blur()
  }
  // Every close of an open tray — the ×, Escape, a tap outside — lets it fall first (PhoneAttachTray).
  const closeTray = () => {
    trayFollowFrom.current = readFollower(phoneRootRef.current)
    restoreAttachFocus.current = document.activeElement === attachRef.current
    // A keyboard still up holds the slot (the tray opened over it and it has not gone down yet): the tray goes at
    // once and the keyboard carries the bar, as it opened at once over it. Falling, it would lift the bar by its
    // whole height above a keyboard that is still there.
    const keyboardUp = keyboardInsetRef.current > 0
    setTray((state) => isTrayOpen(state) ? (keyboardUp ? "closed" : "leaving") : state === "yielding" ? "closed" : state)
  }
  // Escape gives focus to the + immediately, so Enter can reverse a fall. An empty bar folds as the fall
  // starts, which replaces that button: follow the focus to its replacement once React has committed the
  // fold. A focus that has already moved on stays where it went.
  const restoreAttachFocus = useRef(false)
  const trayOpen = isTrayOpen(tray)
  // The end of the rise must not take focus back from a row the reader has already tabbed to.
  useLayoutEffect(() => {
    if (trayOpen) trayRef.current?.focus({ preventScroll: true })
  }, [trayOpen])
  useLayoutEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body
    // A thread's bar has no + at rest: the row's first button takes the focus in its place.
    if (restoreAttachFocus.current && lost) (attachRef.current ?? phoneRootRef.current?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus({ preventScroll: true })
    restoreAttachFocus.current = false
  }, [tray])
  // YIELDING: the prompt has the focus back and the keyboard is on its way. The tray holds the slot until the
  // keyboard's inset has held still for a moment, then goes with the keyboard covering it; with no keyboard at
  // all it goes after a timeout. The keyboard it gave way to is the latch's next reading.
  useEffect(() => {
    if (tray !== "yielding") return
    const timer = setTimeout(() => {
      keyboardLatch = latchKeyboard(keyboardLatch, keyboardHeightFrom(keyboardInset, window.visualViewport?.offsetTop ?? 0), window.innerWidth)
      setTray("closed")
    }, yieldDelay(keyboardInset))
    return () => clearTimeout(timer)
  }, [tray, keyboardInset])
  // ESCAPE CLOSES THE TRAY FIRST, before the drawer or the new-thread page it sits in. Those take Escape from
  // Radix at document CAPTURE, ahead of any handler on the tray, so this listens on the window, a step earlier.
  // Only for a key aimed at the tray: the tray itself, inside it, or the vacuum around it (the body, a dialog's
  // container) — a sign-in modal opened over the page owns its own Escape (lib/layers.ts, rule 4).
  useEffect(() => {
    if (tray === "closed") return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return
      const el = trayRef.current
      const target = event.target
      if (!el || !(target instanceof Node) || !(el.contains(target) || target.contains(el))) return
      event.preventDefault()
      event.stopPropagation()
      attachRef.current?.focus({ preventScroll: true })
      closeTray()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [tray])
  // A TAP OUTSIDE THE COMPOSER CLOSES THE TRAY, as it would have put the keyboard away: the transcript above a
  // reply bar, the new-thread page's header (iMessage closes its drawer the same way). Without it the only way
  // to read the thread under an open tray was to raise the keyboard and then dismiss that. Closed, the tray
  // hands the slot back to no keyboard, and a reply bar with nothing in it folds to its single row.
  //
  // On the CLICK, not the pointerdown: the tap still does what it would have done with the keyboard up (a link
  // in the transcript opens), and it does it where the finger was. Collapsing the slot at pointerdown would grow
  // the transcript before the tap is hit-tested, and a transcript that follows its tail moves its messages
  // down by the tray's height under the finger. A pan ends in no click, so scrolling the transcript leaves the
  // tray up, as it leaves the keyboard up.
  //
  // Only a tap on the surface the composer sits in, though — the drawer or new-thread page holding it, or the
  // page. A layer over it is not that surface: the model sheet the tool row opens and its scrim (portaled
  // beside the page), a menu or a popover. Neither is the composer itself: its rows, the tray, the + and
  // the prompt, which yields to the keyboard on its own focus.
  useEffect(() => {
    if (!trayOpen) return
    const onClick = (event: MouseEvent) => {
      const root = phoneRootRef.current
      const target = event.target
      if (!root || !(target instanceof Element) || root.contains(target)) return
      if (target !== document.body && target !== document.documentElement) {
        if (target.closest(TRAY_LAYER) !== root.closest(TRAY_LAYER)) return
        if (topLevelOf(target) !== topLevelOf(root)) return
      }
      closeTray()
    }
    window.addEventListener("click", onClick, true)
    return () => window.removeEventListener("click", onClick, true)
  }, [trayOpen])
  // A window widened past the phone breakpoint has no tray to draw.
  const isPhone = Boolean(phone)
  useEffect(() => { if (!isPhone) setTray("closed") }, [isPhone])

  if (phone) {
    const canSend = armed && !busy && !uploading
    // The textarea's type is 16px on a phone, not the mockup's 15.5: iOS Safari zooms the whole page
    // into any focused field set below 16px, and the desktop's 13px would do exactly that.
    const page = phone.layout === "page"
    // THE BAR opens (a box with a toolbar) while the field has focus or anything in it, and is a single
    // row otherwise. The textarea is the SAME element in both — every child before it keeps its slot (a
    // `false` holds one) — so opening the box never remounts it and never costs the caret.
    // Resting, the field is a 42px pill: 40px of textarea inside its 1px border, one 20px line.
    const typeClass = page
      ? "px-[18px] py-[14px] text-[17px] leading-[25px]"
      : expanded
        ? "px-3 pt-[10px] pb-1 text-[16px] leading-[22px]"
        : "px-[14px] py-[10px] text-[16px] leading-[20px]"
    const textareaBox = page ? { minHeight, maxHeight } : expanded ? { minHeight: 44, maxHeight: 176 } : { minHeight: 40, maxHeight: 40 }
    const attachLabel = trayOpen ? "Close attach options" : "Attach files"
    // The + opens the attach tray; with the tray open it turns 45° into an × that closes it,
    // as the project rail's add row does. On an empty reply bar the tap that opens the tray also opens the bar,
    // whose toolbar mounts a + of its own already turned: `starting:` gives that one an unturned first frame
    // to turn from. (It opened the file input directly until 2026-12-01: lib/attachTray.ts
    // has why it no longer does.) Until 2026-12-18 the open tray made it a keyboard key that focused the prompt,
    // and nothing on screen said how to put the tray away: the prompt already brings the keyboard back, so the
    // key was a second way to type and no way to close. An upload in flight spins it, and it waits — except as
    // the ×, which is never a reason to wait.
    const attachButton = (size: 36 | 42) => (
      <button
        ref={attachRef}
        type="button"
        data-phone-attach={trayOpen ? "close" : ""}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (trayOpen ? closeTray() : openTray())}
        disabled={busy || (uploading && !trayOpen)}
        title={attachLabel}
        aria-label={attachLabel}
        aria-expanded={trayOpen}
        aria-controls={trayOpen ? trayId : undefined}
        className={`relative flex shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel text-fg active:bg-hover disabled:opacity-45 ${
          size === 42 ? "size-[42px]" : "size-[36px] after:absolute after:-inset-[4px] after:content-['']"
        }`}
      >
        <PhoneAttachGlyph compact={size === 36} spinning={uploading && !trayOpen} tray={tray} />
      </button>
    )
    const textarea = (
      <div className={page ? "relative flex flex-1 flex-col" : "relative min-w-0 flex-1"}>
        {backdropSegments && (
          <div
            ref={contextRef}
            aria-hidden
            data-composer-context-backdrop
            className={`pointer-events-none absolute inset-0 select-none overflow-hidden whitespace-pre-wrap [overflow-wrap:break-word] ${typeClass} text-transparent`}
          >
            {backdropSegments}
          </div>
        )}
        <textarea
          id={id}
          ref={taRef}
          data-1p-ignore
          {...NO_AUTOFILL}
          onScroll={backdropSegments ? syncContextScroll : undefined}
          data-surface={surface}
          data-claims-escape
          value={prose}
          autoFocus={autoFocus}
          disabled={busy}
          onChange={(e) => {
            slash.noteCaret(e.target)
            setProse(e.target.value)
          }}
          onKeyDown={onKeyDown}
          onSelect={(e) => {
            slash.noteCaret(e.currentTarget)
            keptSelection.onSelect(e.currentTarget)
          }}
          onFocus={(e) => {
            setFocused(true)
            keptSelection.onFocus(e.currentTarget)
            // Back to typing: the tray holds the slot until the keyboard has filled it (lib/attachTray.ts). A
            // tray falling meanwhile rises again under the coming keyboard.
            if (isTrayOpen(trayStateRef.current) || trayStateRef.current === "leaving") setTray("yielding")
          }}
          onBlur={(e) => {
            setFocused(false)
            keptSelection.onBlur(e.currentTarget)
          }}
          onPointerDown={keptSelection.onPointerDown}
          onPaste={(e) => {
            const files = [...e.clipboardData.items].filter((i) => i.kind === "file").map((i) => i.getAsFile()!).filter(Boolean)
            if (files.length) {
              e.preventDefault()
              void takeFiles(files)
            }
          }}
          placeholder={placeholder}
          rows={1}
          spellCheck={false}
          style={textareaBox}
          // `flex-1` on the page: the textarea's snapped height is its basis, and it grows to fill the
          // page, so a tap anywhere on the blank page below the prompt lands in it. `overscroll-contain`
          // on a phone: the bar's long draft scrolls inside its box and stops at its end, rather than
          // panning the page under the keyboard (lib/touchPanGuard).
          className={`relative block w-full resize-none bg-transparent ${typeClass} text-fg outline-none placeholder:text-faint scrollbar-none disabled:opacity-60 ${page ? "flex-1" : ""} ${phone ? "overscroll-contain" : ""}`}
        />
      </div>
    )
    const attachmentRow = (attachments.length > 0 || pending.length > 0) && (
      <div className={`flex flex-wrap gap-1.5 ${page ? "px-[18px] pb-3" : "px-3 pb-1"}`}>
        {attachments.map((a, i) => (
          <AttachmentChip
            key={`${a.path}-${i}`}
            attachment={a}
            disabled={busy}
            index={i}
            large={page}
            onOpen={chipHandlers.open}
            onRemove={chipHandlers.remove}
          />
        ))}
        {pending.map((p) => <PendingAttachmentChip key={p.key} pending={p} large={page} />)}
      </div>
    )
    // Under the bar: the strip the keyboard covers (0 without one), else the device's home-indicator
    // inset. Inside this root, so the panel above shrinks rather than the bar floating over it.
    // While the attach tray is up it IS that strip, at the keyboard's height, so the row never moves for
    // the keyboard going down behind it or coming back over it.
    // The slot takes the tray's DRAWN height, not the keyboard's alone: where its rows need more, the tray is
    // taller than the keyboard (lib/attachTray.ts attachTrayDrawn). The tray's own CSS minimum would draw the
    // same box either way; this keeps the number the composer reasons with equal to the one on the screen.
    const drawn = attachTrayDrawn(trayHeight, trayFloor)
    const slot = keyboardSlot(tray, drawn, keyboardInset)
    const sliding = tray === "rising" || tray === "leaving"
    const spacer = keyboardInset > 0 && (tray === "closed" || sliding) ? <div aria-hidden data-keyboard-spacer style={{ height: keyboardInset }} /> : null
    const keyboardSpacer = tray !== "closed" ? (
      <>
      {spacer}
      <PhoneAttachTray
        ref={trayRef}
        id={trayId}
        // Out of the layout while it slides, the tray keeps its own height (the slot is the closed one then).
        slot={sliding ? drawn : slot}
        onFloor={setTrayFloor}
        uploading={uploading}
        uploadingRow={trayRow}
        onFiles={(files, row) => {
          setTrayRow(row)
          void takeFiles(files)
        }}
        motion={tray === "rising" ? "rising" : tray === "leaving" ? "falling" : "settled"}
        host={phoneRootRef}
        rider={page ? toolRowRef : phoneRootRef}
        closedGap={page ? PAGE_CLOSED_GAP : BAR_CLOSED_GAP}
        followFrom={trayFollowFrom}
        onRisen={() => setTray((state) => state === "rising" ? "open" : state)}
        onFallen={() => setTray((state) => state === "leaving" ? "closed" : state)}
      />
      </>
    ) : spacer

    if (page) {
      return (
        <div ref={phoneRootRef} data-phone-composer="page" className={`relative flex min-h-0 flex-1 flex-col ${slot > 0 ? "" : "pb-[env(safe-area-inset-bottom)]"}`}>
          {/* `overscroll-contain`: a long prompt's scroll stops at its end rather than panning the page
              under the keyboard (lib/touchPanGuard). */}
          <div data-scroll-view="one" className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scrollbar-none">
            {/* The menu's anchor is the LINE the `/` is on, not this page-tall column: anchored on the
                column it had no room below and opened above the page's top edge, over the header. An
                invisible copy of the prose up to the `/`, laid out exactly as the textarea's, says where
                that line starts; the strip covers it (one 25px line), and the menu opens below it, under
                the typed name (BELOW_LINE). Inset 3px so a row's name (the menu's 1px border, then px-3.5) starts at
                the prompt's own 18px. */}
            {suggestMenu && slash.tokenStart !== null && (
              <PageLineAnchor before={prose.slice(0, slash.tokenStart)} typeClass={typeClass}>{suggestMenu}</PageLineAnchor>
            )}
            {textarea}
            {attachmentRow}
          </div>
          {/* Opaque: rising with the tray, it passes over the prompt above it (PhoneAttachTray). */}
          <div ref={toolRowRef} data-phone-tool-row className="flex min-w-0 shrink-0 items-center gap-2 bg-bg px-2.5 py-2">
            {attachButton(36)}
            {phone.tools}
          </div>
          {keyboardSpacer}
        </div>
      )
    }

    const caret = phone.caret
    const override = !expanded && phone.override ? phone.override({ editReply: () => taRef.current?.focus(), caret: caret?.("button", true) }) : null
    const sendWord = phone.sendWord ?? "Send"
    const sendProps = {
      type: "button",
      "data-phone-send": "",
      // Keep the caret: pressing Send must not blur the field (the desktop send's own rule).
      onMouseDown: (e: ReactMouseEvent) => e.preventDefault(),
      onContextMenu: (e: ReactMouseEvent) => e.preventDefault(),
      onPointerDown: () => {
        longPressedRef.current = false
        clearTimeout(pressTimerRef.current)
        if (!canSend || !phone.onLongPressSend) return
        const fire = phone.onLongPressSend
        pressTimerRef.current = setTimeout(() => {
          longPressedRef.current = true
          navigator.vibrate?.(12)
          closeTray()
          fire()
        }, LONG_PRESS_MS)
      },
      onPointerUp: () => clearTimeout(pressTimerRef.current),
      onPointerLeave: () => clearTimeout(pressTimerRef.current),
      onPointerCancel: () => clearTimeout(pressTimerRef.current),
      onClick: () => {
        // A tap that sends ends the press, whatever became of its pointerup. iOS Safari can deliver the
        // click while the long-press timer is still armed (a pointerup late or lost to a re-render), and the
        // timer then fired 500ms later with the words this send had just cleared, as a send-now that
        // interrupts the turn: two identical bubbles, 430ms and 575ms apart in the audit log (2026-12-01,
        // 2026-12-07), and the only two interrupts ever logged.
        clearTimeout(pressTimerRef.current)
        // The long press already sent; the click that ends it must not send again.
        if (longPressedRef.current) {
          longPressedRef.current = false
          return
        }
        // Sent from under the tray: what it was open for has gone with the message.
        closeTray()
        onSubmit()
      },
      disabled: !canSend,
      title: phone.onLongPressSend ? `${sendWord} · hold to send now` : sendWord,
      "aria-label": sendWord,
    } as const
    // `[-webkit-touch-callout:none]` + `select-none` on both: a long press must not raise iOS's callout.
    //
    // THE THREAD'S SEND says how the message goes out, and ends in the bar's caret, which is live whether or not
    // there is anything to send. With nothing to send the pill is the quiet fill rather than a faded white one:
    // the caret on it is not disabled, so the pill cannot look it.
    const sendSplit = caret && (
      <div data-phone-split className={`flex h-[36px] shrink-0 rounded-full transition-colors ${canSend || busy ? "bg-fg text-bg" : "bg-panel-2 text-muted"}`}>
        <button
          {...sendProps}
          className="relative flex select-none items-center justify-center rounded-l-full pl-[14px] pr-[9px] text-[14px] font-semibold leading-[20px] outline-none [-webkit-touch-callout:none] after:absolute after:inset-x-0 after:-inset-y-[4px] after:content-[''] enabled:active:bg-bg/15 focus-visible:bg-bg/15"
        >
          {/* Level in the pill by the line height above, set and not inherited (PhoneBarControls PHONE_BAR_LABEL). */}
          {busy ? <PhoneSendGlyph compact busy /> : <span>{sendWord}</span>}
        </button>
        {caret("box", canSend)}
      </div>
    )
    // The ↑ is solid whenever there is something to send; with nothing it is the same disc, dimmed.
    const sendDisc = (compact: boolean) => (
      <button
        {...sendProps}
        className={`relative flex shrink-0 select-none items-center justify-center rounded-full bg-fg text-bg [-webkit-touch-callout:none] disabled:opacity-35 ${
          compact ? "size-[36px] after:absolute after:-inset-[4px] after:content-['']" : "size-[42px]"
        }`}
      >
        <PhoneSendGlyph compact={compact} busy={Boolean(busy)} />
      </button>
    )

    return (
      <div ref={phoneRootRef} data-phone-composer="bar" data-phone-composer-open={expanded ? "" : undefined} className="relative bg-bg">
        <div className={`px-2.5 pt-2 ${slot > 0 ? "pb-2.5" : "pb-[max(10px,env(safe-area-inset-bottom))]"}`}>
          {override && <div data-phone-bar-override className="flex min-w-0 items-end gap-2">{override}</div>}
          <div
            // Hidden, not unmounted, under an override: `editReply` focuses this textarea inside the
            // tap that asked for it, which is what makes iOS raise the keyboard at all.
            className={override ? "pointer-events-none absolute h-0 w-0 overflow-hidden opacity-0" : "flex min-w-0 items-end gap-2"}
          >
            {!expanded && !caret && attachButton(42)}
            <div
              className={`relative min-w-0 flex-1 border border-border-strong bg-panel ${
                expanded ? "rounded-[20px] pb-2" : "flex rounded-[21px]"
              }`}
            >
              {suggestMenu}
              {textarea}
              {expanded && attachmentRow}
              {expanded && (
                <div data-phone-composer-toolbar className="flex min-w-0 items-center gap-2 px-2 pt-1">
                  {attachButton(36)}
                  <PhoneBarHoldContext.Provider value={setHeld}>{phone.tools}</PhoneBarHoldContext.Provider>
                  <span className="flex-1" />
                  {sendSplit ?? sendDisc(true)}
                </div>
              )}
              {!expanded && caret?.("field", false)}
            </div>
            {!expanded && !caret && sendDisc(false)}
          </div>
        </div>
        {keyboardSpacer}
      </div>
    )
  }

  // The text's top and bottom padding, shared with the marker backdrop behind it.
  const textPadding = `${lead ? PROMPT_LEAD_TEXT_TOP : "pt-2.5"} ${footer ? "pb-2" : "pb-2.5"}`

  return (
    // Focused = the accent border: the visual handoff from the nav chevron to the box.
    // While a file drags over, the border dashes and a hint overlay appears (screenshot intake).
    // `data-composer-box` is the bordered box itself: the Goal panel spans exactly its two edges.
    <div
      data-composer-box
      className={`group relative ${PROMPT_BOX_CORNER} border bg-bg transition-colors focus-within:border-accent ${
        dragging ? "border-dashed border-accent" : "border-border"
      }`}
      {...(fileDrop ? {} : ownDrop.handlers)}
    >
      {dragging && (
        <div className={`pointer-events-none absolute inset-0 z-10 flex items-center justify-center ${PROMPT_BOX_CORNER} bg-bg/80 text-[12px] text-muted`}>
          Drop file to attach
        </div>
      )}
      {suggestMenu}
      {/* The textarea and its marker backdrop share one box: the wrapper is a plain block (no layout
          change from the bare textarea), the mirror fills it behind the transparent-backgrounded
          textarea, and the padding/typography class string is IDENTICAL on both by construction —
          any drift between them detaches every pill from its token. */}
      <div className="relative">
        {/* The lead stands on the first line, in the box's corner at the footer row's inset (lib/iconRhythm.ts
            PROMPT_LEAD_HEIGHT). The clip keeps it inside the box when the text scrolls it away. */}
        {lead && (
          <div className="pointer-events-none absolute inset-0 z-[1] overflow-hidden">
            <div
              ref={leadRef}
              data-composer-lead
              className="pointer-events-auto absolute flex max-w-[60%] items-center"
              style={{ left: PROMPT_ROW_INSET, top: PROMPT_ROW_INSET, height: PROMPT_LEAD_HEIGHT }}
            >
              {lead}
            </div>
          </div>
        )}
        {backdropSegments && (
          <div
            ref={contextRef}
            aria-hidden
            data-composer-context-backdrop
            className={`pointer-events-none absolute inset-0 select-none overflow-hidden whitespace-pre-wrap [overflow-wrap:break-word] px-3.5 ${textPadding} text-[13px] leading-relaxed text-transparent`}
            style={{ paddingRight: footer ? undefined : rail.reserve, textIndent: leadIndent || undefined }}
          >
            {backdropSegments}
          </div>
        )}
        <textarea
          id={id}
          ref={taRef}
          // 1Password's extension offers to create an SSH key on any bare textarea it focuses; this is
          // its documented opt-out. Every prose textarea in the app carries it.
          data-1p-ignore
          {...NO_AUTOFILL}
          onScroll={backdropSegments || lead ? syncContextScroll : undefined}
          data-surface={surface}
          // Escape here BLURS (onKeyDown below; on /full it leaves fullscreen instead); the enclosing
          // ThreadSheet reads this to leave the key to us instead of dismissing itself on the same press.
          data-claims-escape
          value={prose}
          autoFocus={autoFocus}
          disabled={busy}
          onChange={(e) => {
            // Typing takes the box back from dictation (lib/dictation.ts).
            dictation.cancel()
            slash.noteCaret(e.target)
            setProse(e.target.value)
          }}
          onKeyDown={onKeyDown}
          onSelect={(e) => {
            slash.noteCaret(e.currentTarget)
            keptSelection.onSelect(e.currentTarget)
          }}
          onFocus={(e) => {
            setFocused(true)
            keptSelection.onFocus(e.currentTarget)
          }}
          onBlur={(e) => {
            setFocused(false)
            keptSelection.onBlur(e.currentTarget)
          }}
          onPointerDown={keptSelection.onPointerDown}
          onPaste={(e) => {
            // Any file item claims the whole paste (preventDefault) — deliberately. An image paste
            // usually carries a junk text/html or filename text/plain fallback that must NOT be
            // inserted as text. Known trade-off: a genuinely mixed text+file clipboard loses its text
            // half; revisit only with a heuristic that can tell the fallback from real prose.
            const files = [...e.clipboardData.items].filter((i) => i.kind === "file").map((i) => i.getAsFile()!).filter(Boolean)
            if (files.length) {
              e.preventDefault()
              void takeFiles(files)
            }
          }}
          placeholder={placeholder}
          rows={1}
          spellCheck={false}
          style={{ minHeight, maxHeight, paddingRight: footer ? undefined : rail.reserve, textIndent: leadIndent || undefined }}
          // With a footer strip the box is an INSET-FOOTER layout: the strip below already reserves the
          // vertical band the floating buttons occupy, so the text runs FULL width (no right rail carved
          // out of every line). Without a footer the box is a single compact row and the right padding is
          // what keeps text from sliding under the floating paperclip/send buttons. `relative` keeps the
          // caret and text painting above the marker backdrop behind it.
          className={`relative block w-full resize-none bg-transparent px-3.5 ${textPadding} text-[13px] leading-relaxed text-fg outline-none placeholder:text-muted scrollbar-none disabled:opacity-60`}
        />
      </div>
      {/* Attachment chips along the bottom row — one square tile per attached file (image thumbnail or
          file-type icon), each removable. The paths still live in `value`; these tiles just render them
          instead of the raw absolute-path text. Reserve the right rail so tiles never slip under the
          paperclip/send buttons on the last row. */}
      {(attachments.length > 0 || pending.length > 0) && (
        <div className="flex flex-wrap gap-1.5 px-3 pb-2" style={{ paddingRight: rail.reserve }}>
          {attachments.map((a, i) => (
            <AttachmentChip
              key={`${a.path}-${i}`}
              attachment={a}
              disabled={busy}
              index={i}
              onOpen={chipHandlers.open}
              onRemove={chipHandlers.remove}
            />
          ))}
          {pending.map((p) => <PendingAttachmentChip key={p.key} pending={p} />)}
        </div>
      )}
      {/* Inline footer strip along the bottom edge — always reserved below the auto-growing text. Its
          controls are 24px on the 7px inset (8px from the box's outer edge), below and to the left, and the
          rail's marks stand on the same inset below and to the right, so the model chip and Send each sit in
          their corner with an arc that shares the box's centre (lib/iconRhythm.ts PROMPT_ROW_INSET). The chip
          sat 9px from the left and 12px from the bottom, and Send 9px from both, until 2026-11-07. */}
      {/* Reserve the right-side action rail. Without this, three shrinkable readouts can extend under
          the absolutely positioned paperclip/send buttons on narrow composers. */}
      {footer && <div className={`flex min-w-0 flex-wrap items-center gap-1 ${PROMPT_FOOTER_ROW}`} style={{ paddingRight: rail.reserve }}>{footer}</div>}
      {/* Outlined controls keep 8px between edges; prose reserves the same clearance. */}
      {railLead && <div className="absolute flex items-center" style={{ right: rail.right.lead, bottom: railBottom }}>{railLead}</div>}
      {/* Attach: a hidden file input driven by the paperclip. Sits in the right rail LEFT of the send
          button, so it never overlaps the mode/model footer or the send
          affordance. Accept is the shared extension allowlist; the /attach route re-validates. */}
      <input
        ref={fileRef}
        type="file"
        multiple
        accept={ATTACHMENT_ACCEPT}
        className="hidden"
        onChange={(e) => {
          void takeFiles(e.target.files)
          e.target.value = "" // reset so re-picking the same file fires change again
        }}
      />
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={busy || uploading}
        title="Attach files"
        aria-label="Attach files"
        // With no rail action the paperclip TAKES the rail-action slot — at its OWN offset, not the
        // rail action’s, because it paints 1px less dead space on that side (lib/iconRhythm.ts).
        style={{ right: rail.right.paperclip, bottom: railBottom }}
        className={`icon-focus-outline absolute flex ${RAIL_MARK_SQUARE} items-center justify-center text-muted transition-[color,background-color] enabled:hover:bg-hover-strong enabled:hover:text-fg disabled:opacity-50`}
      >
        {uploading ? GLYPH.paperclipUploading : GLYPH.paperclip}
      </button>
      {micShown && (
        <button
          type="button"
          data-dictation={dictation.state}
          // Keep the caret where it is: dictation inserts there (the send button's own rule).
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            // Starting from outside the box: dictate at the end of the draft, with the caret there, so
            // whatever is typed next follows the spoken words.
            const el = taRef.current
            if (dictation.state === "idle" && el && document.activeElement !== el) {
              el.focus({ preventScroll: true })
              el.setSelectionRange(el.value.length, el.value.length)
            }
            void dictation.toggle()
          }}
          disabled={busy || dictation.state === "installing" || dictation.state === "starting"}
          aria-pressed={dictation.state === "listening"}
          title={
            dictation.state === "listening"
              ? "Stop dictation"
              : dictation.state === "installing"
                ? "Downloading the on-device speech model…"
                : dictation.state === "starting"
                  ? "Starting the microphone…"
                  : "Dictate — transcribed on this device"
          }
          aria-label={dictation.state === "listening" ? "Stop dictation" : "Dictate"}
          style={{ right: rail.right.mic, bottom: railBottom }}
          // Listening swaps the GLYPH for live level bars at full foreground, never a fill: a filled square
          // is ink edge to edge, and at this slot's box gap it would sit ~6px off the paperclip's ink
          // instead of ~14. (A red, pulsing microphone was tried first and rejected, 2026-10-08.)
          className={`icon-focus-outline absolute flex ${RAIL_MARK_SQUARE} items-center justify-center transition-[color,background-color] enabled:hover:bg-hover-strong disabled:opacity-50 ${
            dictation.state === "listening" ? "text-fg" : "text-muted enabled:hover:text-fg"
          }`}
        >
          {dictation.state === "installing" || dictation.state === "starting" ? (
            GLYPH.micStarting
          ) : dictation.state === "listening" && dictation.stream ? (
            <DictationLevel stream={dictation.stream} />
          ) : (
            GLYPH.mic
          )}
        </button>
      )}
      {send ? (
        <SendSplitButton
          // `uploading` mirrors the Enter gate above: sending mid-upload dropped the pending attachment.
          armed={armed && !busy && !uploading}
          busy={busy}
          mode={send.mode}
          running={send.running}
          steerable={send.steerable !== false}
          right={rail.right.send}
          bottom={railBottom}
          onMode={send.onMode}
          onSend={sendHandlers.onSend}
          onSendAndNext={surface === "chatComposer" && paneEnabled() ? sendHandlers.onSendAndNext : undefined}
          onMenuClosed={sendHandlers.onMenuClosed}
        />
      ) : (
      <button
        type="button"
        // Prevent the mousedown default so clicking Send never blurs the textarea (the repo's idiom for
        // every submit affordance that sits beside a live input). Focus then never leaves the box on the
        // click path, so there is nothing to restore — and a surface that blurs on send stays in charge.
        onMouseDown={(e) => e.preventDefault()}
        onClick={submit}
        // `uploading` mirrors the Enter gate above: sending mid-upload dropped the pending attachment.
        disabled={!hasContent || busy || uploading}
        title="Send (Enter · ⌘⏎ sends now)"
        aria-label="Send"
        // Never `transition-all`: it animates box-shadow, which holds the focus edge back (styles.css).
        style={{ right: rail.right.send, bottom: railBottom }}
        className={`icon-focus-outline absolute flex ${RAIL_MARK_SQUARE} items-center justify-center transition-[color,background-color,opacity,scale] ${
          // Primary actions use neutral contrast; the accent marks focus.
          hasContent && !busy && !uploading
            ? "bg-fg text-bg hover:opacity-90 active:scale-95"
            : "bg-panel-2 text-muted"
        }`}
      >
        {busy ? GLYPH.sendBusy : GLYPH.send}
      </button>
      )}
    </div>
  )
}

// One attached file as a square tile. An image renders a /local-image thumbnail (object-cover, the same
// gated route the transcript uses), or the file itself when this tab is the one that sent it; a document renders a bordered tile with a file glyph and its
// extension. A broken image (route 4xx / missing file) falls back to the document tile so a stale path is
// never a blank square. `title` carries the full path so the raw location is still one hover away.
//
// THE TILE OPENS WHAT IT SHOWS. A tap on a picture opens the lightbox viewer on it, paging through the
// draft's other pictures (previewAttachment below); a tap on a document opens it the way a path in a
// message does. A thumbnail this size cannot tell two screenshots apart, so until 2026-12-03 the only way
// to check the right one was attached was to send it.
//
// The × removes just this path from the draft. A mouse finds it on hover; a finger has no hover, so on a
// touch screen it is always drawn and its hit area grows past the 16px dot (`after:` inset) to a ~32px
// square. Until 2026-12-03 it was hover-only everywhere, which left a phone no way to drop a wrong pick.
// A memo: the box renders on every keystroke, and a tile is drawn again only when it or its place moves.
const AttachmentChip = memo(function AttachmentChip({
  attachment,
  index,
  disabled,
  large,
  onOpen,
  onRemove,
}: {
  attachment: { path: string; kind: "image" | "file" }
  /** Its place in the draft's list, which the two handlers act on. */
  index: number
  disabled?: boolean
  /** The phone's new-thread page, which has the room: 64px rather than 44px. */
  large?: boolean
  onOpen: (index: number) => void
  onRemove: (index: number) => void
}) {
  const project = useProjectScope()
  const base = basename(attachment.path)
  // A picture this tab just sent is drawn from the file still in hand, not downloaded back (lib/uploadedFiles.ts).
  const sent = uploadedFile(attachment.path) !== undefined
  const src = useUploadedFileUrl(attachment.path, localImageUrl(attachment.path, { project, width: devicePixels(large ? 64 : 44) }))
  const tile = tileSize(large)
  return (
    // The tile drags out as its file (lib/localFileDrag.ts): the attachment is a real file on this
    // machine, and the tile is the only handle on it until the message is sent.
    <div data-attachment-chip className={`group/att relative ${tile}`} title={base} {...localFileDragProps(attachment.path)}>
      <button
        type="button"
        onClick={() => onOpen(index)}
        aria-label={`Preview ${base}`}
        className={`block ${tile} rounded-md outline-none focus-visible:ring-1 focus-visible:ring-focus-ink-60 [-webkit-tap-highlight-color:transparent]`}
      >
        <AttachmentTile
          name={base}
          kind={attachment.kind}
          large={large}
          // A picture this tab sent is its own file (`src`, an object URL). Any other is the smallest copy that
          // fills the chip at this density (server/local-image-renditions.ts): a phone photo drawn at 44px was
          // downloaded whole. A `srcset` would outrank the object URL, so a sent file takes none.
          src={src}
          srcSet={sent ? undefined : localImageSrcSet(attachment.path, project)}
          sizes={sent ? undefined : large ? "64px" : "44px"}
          // The viewer opens the attachment at this size (Lightbox viewerBox): the server never sized a
          // file just picked or pasted.
          onLoad={(img) => learnLoadedImageSize(attachment.path, img.naturalWidth, img.naturalHeight, img.currentSrc)}
        />
      </button>
      <button
        type="button"
        onClick={() => onRemove(index)}
        disabled={disabled}
        title={`Remove ${base}`}
        aria-label={`Remove ${base}`}
        className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-border bg-bg text-muted opacity-0 transition-opacity after:absolute after:-inset-2 after:content-[''] hover:text-fg focus-visible:opacity-100 group-hover/att:opacity-100 disabled:hidden pointer-coarse:-right-2 pointer-coarse:-top-2 pointer-coarse:h-5 pointer-coarse:w-5 pointer-coarse:text-fg pointer-coarse:opacity-100"
      >
        <X size={10} strokeWidth={2.5} />
      </button>
    </div>
  )
})

const tileSize = (large?: boolean) => (large ? "h-16 w-16" : "h-11 w-11")

/** What a batch's failed uploads say: the one file and its reason, or every file and the reason they share. */
function attachFailure(failed: readonly { name: string; error: string }[]): string {
  if (failed.length === 1) return `Could not attach ${failed[0]!.name}: ${failed[0]!.error}`
  const reasons = new Set(failed.map((f) => f.error))
  const reason = reasons.size === 1 ? ` (${failed[0]!.error})` : ""
  return `Could not attach ${failed.length} files${reason}: ${failed.map((f) => f.name).join(", ")}`
}

// WHAT AN ATTACHMENT TILE SHOWS, drawn the same way while its file uploads (PendingAttachmentChip) and once it
// is in the draft (AttachmentChip), so the hand-over between them changes nothing on the screen. Whether it is a
// picture is the draft's call, by extension (lib/imagePaths.ts composerAttachmentKind): an SVG is a document, and
// a PNG the browser gave no MIME type is still a picture. A picture that cannot be decoded (a stale path, a
// route's 404, bytes that are not an image) falls back to the document tile, so it is never a blank square.
function AttachmentTile({ name, kind, large, sending, src, srcSet, sizes, onLoad }: {
  name: string
  kind: "image" | "file"
  large?: boolean
  /** Going up: a picture spins over its dimmed face, and a document in its icon's place, where a spinner drawn over
   * the icon tangled with it. The tile picks one, so a picture that falls back to the document tile spins once. */
  sending?: boolean
  src: string | null
  srcSet?: string
  sizes?: string
  onLoad?: (img: HTMLImageElement) => void
}) {
  const [broken, setBroken] = useState(false)
  const tile = tileSize(large)
  if (kind === "image" && !broken) {
    return (
      <>
        <img
          src={src ?? undefined}
          srcSet={srcSet}
          sizes={sizes}
          decoding="async"
          alt={name}
          onLoad={(e) => onLoad?.(e.currentTarget)}
          onError={() => setBroken(true)}
          className={`${tile} rounded-md border border-border object-cover`}
        />
        {sending && (
          <span className="absolute inset-0 flex items-center justify-center rounded-md bg-bg/40">
            <Loader2 size={large ? 20 : 16} strokeWidth={2.25} className="animate-spin text-fg" aria-hidden />
          </span>
        )}
      </>
    )
  }
  const ext = (name.includes(".") ? name.split(".").pop()! : "").toUpperCase()
  return (
    <div className={`flex ${tile} flex-col items-center justify-center gap-0.5 rounded-md border border-border bg-panel-2 px-1`}>
      {sending
        ? <Loader2 size={large ? 20 : 15} strokeWidth={2} className="shrink-0 animate-spin text-muted" aria-hidden />
        : <FileText size={large ? 20 : 15} strokeWidth={2} className="shrink-0 text-muted" />}
      {/* `-mx-1` cancels the tile's px-1 for the LABEL only: the inset is there to give the icon
          air, and spending it on the badge too left 34px of the tile's 44 for text. At 8px caps
          that is ~5.5px a character, so a seven-letter extension clipped to "PARQ…" — measured
          39px needed against 34px available, once .parquet/.sqlite3 became attachable. The icon
          keeps its inset; the label now gets the full 42px and every extension up to seven
          characters fits. */}
      {ext && <span className="-mx-1 max-w-[calc(100%+0.5rem)] truncate text-[8px] font-medium leading-none text-muted-80">{ext}</span>}
    </div>
  )
}

// A file of the upload in flight, drawn where its chip will land, as the chip will draw it (AttachmentTile):
// faded while it waits its turn, with a spinner while it goes up, and whole once it has landed. It becomes an
// AttachmentChip, on the same pixels, when the batch commits its paths to the draft.
type PendingAttachment = { key: string; file: File; name: string; stage: "waiting" | "sending" | "landed" }

function PendingAttachmentChip({ pending, large }: { pending: PendingAttachment; large?: boolean }) {
  const { file, name, stage } = pending
  const kind = composerAttachmentKind(name)
  const [src, setSrc] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (kind !== "image") return
    const made = URL.createObjectURL(file)
    setSrc(made)
    return () => URL.revokeObjectURL(made)
  }, [file, kind])
  const tile = tileSize(large)
  return (
    <div
      data-attachment-pending={stage}
      role="img"
      aria-label={stage === "landed" ? `${name} uploaded` : `Uploading ${name}`}
      title={name}
      className={`relative ${tile} shrink-0 transition-opacity duration-200 ${stage === "landed" ? "opacity-100" : stage === "sending" ? "opacity-70" : "opacity-40"}`}
    >
      <AttachmentTile name={name} kind={kind} large={large} src={src} sending={stage === "sending"} />
    </div>
  )
}

// Opens one attachment of a draft. A picture opens in the lightbox viewer with the draft's other pictures
// beside it, so a draft of three screenshots pages through all three, and the viewer's one action is to
// remove the picture on screen from the draft; anything else opens the way a path in a message does
// (lib/local-file-links.ts).
function previewAttachment(attachments: readonly { path: string; kind: "image" | "file" }[], index: number, remove: (path: string) => void, project?: string) {
  const picked = attachments[index]
  if (!picked) return
  if (picked.kind !== "image") return openLocalPath(picked.path)
  const pictures = attachments.filter((a) => a.kind === "image")
  openLightbox(pictures.map((a) => ({ ...lightboxImageFor(a.path, null), ...(project ? { project } : {}) })), pictures.indexOf(picked), remove)
}

// The phone page's anchor for the `/` menu: a strip over the line the token sits on. The mirror is the
// prose before the `/` in the textarea's own type and padding, so its marker lands where the `/` does;
// the strip then sits at the marker's line. Measured after layout, and again whenever the text before
// the `/` changes, which is all that can move the line.
function PageLineAnchor({ before, typeClass, children }: { before: string; typeClass: string; children: ReactNode }) {
  const marker = useRef<HTMLSpanElement>(null)
  const [top, setTop] = useState<number | null>(null)
  useLayoutEffect(() => {
    setTop(marker.current ? marker.current.offsetTop : null)
  }, [before, typeClass])
  return (
    <>
      <div aria-hidden className={`pointer-events-none invisible absolute inset-x-0 top-0 whitespace-pre-wrap [overflow-wrap:break-word] ${typeClass}`}>
        {before}<span ref={marker}>/</span>
      </div>
      {top !== null && (
        <div aria-hidden data-slash-line className="pointer-events-none absolute inset-x-[3px] h-[25px]" style={{ top }}>{children}</div>
      )}
    </>
  )
}
