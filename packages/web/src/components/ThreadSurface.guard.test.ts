import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// A THREAD BEHAVIOUR IS WIRED ONCE, IN THE SHELL (components/ThreadSurface.tsx), and never in a surface's
// own component. A thread is drawn in the board's pane, in its drawer and on its full-screen page (all
// three ChatView, since the queue card went on 2026-11-10); until 2026-10-13 the card (TodosView) and
// ChatView each assembled the thread's contexts,
// its answering controller and its send scope by hand, so whatever was added to one was simply absent
// from the other — a file dropped anywhere on a queue card went into its prompt box, and the same drop on
// the drawer or the full-screen page did nothing (maintainer). These pin the structure that makes it so: the pieces below appear in the shell and nowhere
// else, every surface mounts the shell, and the prompt box takes its surface from the shell alone.
//
// If one of these fails on your change, the thing you are adding belongs in ThreadSurface.tsx, where
// every surface gets it. Fixtures and tests are exempt: they mount pieces in isolation on purpose.

const src = fileURLToPath(new URL("../", import.meta.url))
const production = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file))
const sources = new Map(production.map((file) => [file, readFileSync(`${src}/${file}`, "utf8")]))
const filesWith = (needle: string) => [...sources].filter(([, text]) => text.includes(needle)).map(([file]) => file).sort()

const SHELL = "components/ThreadSurface.tsx"

test("the thread's contexts, its answering controller and its drop zone are wired in the shell alone", () => {
  // What the shell provides — a provider anywhere else is a second, partial shell.
  for (const provider of ["ThreadSlugContext.Provider", "QueueDismissContext.Provider", "SendScopeContext.Provider", "ComposerSendContext.Provider", "<RegisteredAnsweringProvider", "<TranscriptCommentsProvider", "<TranscriptCommentLayer", "<QuestionNavProvider", "<CustomSnoozeProvider"]) {
    assert.deepEqual(filesWith(provider), [SHELL], `${provider} is mounted by ThreadSurface, for every surface at once`)
  }
  // What the shell calls — each also appears in the module that defines it.
  assert.deepEqual(filesWith("useLiveAnswering("), [SHELL, "lib/answering.ts"].sort())
  assert.deepEqual(filesWith("useSendScope("), [SHELL, "lib/sendScope.tsx"].sort())
  assert.deepEqual(filesWith("useComposerSendHandle("), [SHELL, "lib/sendScope.tsx"].sort())
  assert.deepEqual(filesWith("useFileIntakeHandle("), [SHELL, "lib/fileDrop.ts"].sort())
  assert.deepEqual(filesWith("useTranscriptCommentsController("), ["components/TranscriptComments.tsx", SHELL].sort())
  assert.deepEqual(filesWith("useQuestionNavController("), ["components/OpenQuestionsCount.tsx", SHELL].sort())
  // A drop zone is the thread surface's, or a prompt box's own where the box is not a thread's.
  assert.deepEqual(filesWith("useFileDropZone("), ["components/Composer.tsx", SHELL, "lib/fileDrop.ts"].sort())
})

test("every surface that draws a thread's prompt box mounts the shell, once", () => {
  const surfaces = ["components/ChatView.tsx"]
  assert.deepEqual(filesWith("<ThreadSurface").filter((file) => file !== SHELL), surfaces, "a new surface is added here on purpose")
  for (const file of surfaces) {
    const text = sources.get(file)!
    assert.equal((text.match(/useThreadSurface\(/g) ?? []).length, 1, `${file} calls useThreadSurface once`)
    assert.equal((text.match(/<ThreadSurface\b/g) ?? []).length, 1, `${file} mounts one ThreadSurface`)
    // The zone is the shell's: a surface that binds a drag handler of its own has forked it.
    assert.doesNotMatch(text, /\bon(?:Drop|DragOver|DragEnter|DragLeave)=/, `${file} binds no drag handlers of its own`)
  }
  // A page that is one thread's widens that thread's zone to itself (ThreadPageZone) — the shell's
  // element, mounted by the full-screen page and by the board's one-thread pane around its thread and rail,
  // neither of which binds a drag handler of its own. It is defined in a module of its own, which the
  // shell reads its context from, so the pane can mount it at first paint without loading the shell.
  const PAGE_ZONE = "components/ThreadPageZone.tsx"
  const pageZones = ["components/StandaloneThreadPage.tsx", "components/ThreadPane.tsx"]
  assert.deepEqual(filesWith("<ThreadPageZone").filter((file) => file !== SHELL && file !== PAGE_ZONE), pageZones)
  assert.deepEqual(filesWith("useThreadPageZone("), [PAGE_ZONE, SHELL].sort(), "only the shell hands its zone up to the page")
  for (const file of pageZones) assert.doesNotMatch(sources.get(file)!, /\bon(?:Drop|DragOver|DragEnter|DragLeave)=/)
  assert.match(sources.get(SHELL)!, /<div \{\.\.\.root\} \{\.\.\.\(pageZone \? null : zone\)\} data-thread-surface=/, "one zone: a surface whose page took it binds none on its own root")
  // The box is drawn through ThreadActionBar, by ChatView.
  assert.deepEqual(filesWith("<ThreadComposerBox"), ["components/ThreadActionBar.tsx"])
  assert.deepEqual(filesWith("<ThreadActionBar"), ["components/ChatView.tsx"])
})

// WHAT A MESSAGE MEANS — which awaiting fence is settled, which registered question the message carries or
// restates, which answers it pairs with, whether its fenced questions are answerable — was derived three
// times (the queue card and both of the thread view's columns) and handed to Message at four call sites,
// kept alike by tests that grepped each copy for the same line. One of each now.
test("what each transcript message means is derived in the shell alone, and handed to Message in one place", () => {
  // The derivations: called by the shell, and otherwise only inside the module that defines one, or
  // where a sibling rule replays one (settledQuestions replays the placement).
  for (const derive of ["registeredStandingAt(", "settledQuestionPositions("]) {
    assert.deepEqual(filesWith(derive), [SHELL], `${derive} is the shell's call`)
  }
  for (const derive of ["pairAllAnswers(", "unrenderedAnswers("]) {
    assert.deepEqual(filesWith(derive), [SHELL, "lib/answersMessage.ts"], `${derive} is the shell's call`)
  }
  assert.deepEqual(filesWith("placeQuestions("), [SHELL, "lib/settledQuestions.ts"])
  assert.deepEqual(filesWith("useFenceQuestions("), ["components/RegisteredQuestionCards.tsx", SHELL])
  assert.equal((sources.get(SHELL)!.match(/const awaitingCut = /g) ?? []).length, 1)
  for (const [file, text] of sources) if (file !== SHELL) assert.doesNotMatch(text, /const awaitingCut = /, `${file} computes no stale-fence cut of its own`)

  // The hand-over: ThreadMessage, beside Message. Nothing else passes Message what the thread says.
  const chat = sources.get("components/ChatView.tsx")!
  for (const prop of ["shadowedBy={", "settledPlaced={", "fenceQuestions={", "restingCardShown={", "staleAwaiting={"]) {
    assert.deepEqual(filesWith(prop), ["components/ChatView.tsx"], `${prop} is passed in ChatView.tsx alone`)
    assert.equal(chat.split(prop).length - 1, 1, `${prop} is passed once, by ThreadMessage`)
  }
  // It takes the message's meaning, which only the shell can make (MessageMeaning is branded), and what a
  // layout decides — nothing a surface could get wrong. Memoized: the meaning keeps its identity while its
  // parts do, so a change to the transcript renders only the messages it touched.
  assert.match(chat, /export const ThreadMessage = memo\(function ThreadMessage\(\{ meaning, showSendButton \}: \{ meaning: MessageMeaning; showSendButton\?: boolean \}\)/)
  assert.equal((chat.match(/<ThreadMessage meaning=\{transcript\.meaningOf\(/g) ?? []).length, 1, "the surface hands it the shell's meaning")
  // Outside a surface it throws, like the prompt box.
  assert.match(sources.get(SHELL)!, /if \(!transcript\) throw new Error\(/)

  // Every surface draws its transcript through it. A bare Message on a surface is a line that carries no
  // question — a queued bubble, a lifted wake — and takes the message and its pairing only.
  const bare = /^<Message (?:key=\{`[^`]*`\} )?m=\{[^}]+\}(?: paired=\{[^}]+\})? \/>$/
  for (const [file, viaThreadMessage, own] of [["components/ChatView.tsx", 1, 1]] as const) {
    const text = sources.get(file)!
    assert.equal((text.match(/<ThreadMessage\b/g) ?? []).length, viaThreadMessage, `${file} draws its transcript messages through ThreadMessage`)
    const sites = text.match(/<Message [^\n]*?\/>/g) ?? []
    for (const site of sites) assert.match(site, bare, `${file}: ${site}`)
    assert.equal((text.match(/<Message\b/g) ?? []).length, sites.length + own, `${file} has no other Message site`)
  }
})

// WHAT A SURFACE DRAWS, AND WHAT IT READS AROUND IT — the list it draws of its transcript, the status rung
// at that list's tail, an earlier page and the ops a thread lists — were built once per surface until
// 2026-10-14, and two had drifted: the thread view's model read the running background calls the card's
// had taken out, and the line of counts went on listing watches the rail had learned to leave out.
test("the drawn transcript, the status rung, an earlier page and a thread's ops each have one source", () => {
  const surfaces = ["components/ChatView.tsx"]
  // The list (useThreadMessages): its steps are the shell's calls, and each surface calls it once.
  for (const step of ["useTranscriptHeldForBoard(", "useRefusedFences("]) assert.deepEqual(filesWith(step), [SHELL], `${step} is a step of useThreadMessages`)
  for (const step of ["useArrivedQuestions(", "useSettledQuestions("]) assert.deepEqual(filesWith(step), ["components/RegisteredQuestionCards.tsx", SHELL], `${step} is a step of useThreadMessages`)
  assert.deepEqual(filesWith("useThreadMessages("), [...surfaces, SHELL].sort())
  for (const file of surfaces) assert.equal((sources.get(file)!.match(/useThreadMessages\(/g) ?? []).length, 1, `${file} builds its list once`)

  // The status rung (useRuntimeTail, RuntimeStatusSlot): derived and drawn in ChatView, mounted once per surface.
  for (const derive of ["runtimeStatusGapFor(", "<RuntimeStatusLadder"]) assert.deepEqual(filesWith(derive), ["components/ChatView.tsx"])
  // The ladder is one function in a module of its own (2026-12-02), asked by the slot's model and, through
  // restingCardWins, by every "the resting card states this fence" decision: the shell's `restingShown` and
  // the fences it restates or carries (lib/restatedFences restOf), FenceCard's fallback null, and the
  // card's own Snooze rule (AwaitingBackgroundCard restSnoozeSlot), which the phone's bar and ⋯ sheet read:
  // a Snooze offered under a rung that outranks the card is the card's verb drawn where the card is not.
  assert.deepEqual(filesWith("function runtimeStatusRung("), ["components/runtimeStatusRung.ts"])
  assert.deepEqual(filesWith("runtimeStatusRung("), ["components/ChatView.tsx", "components/runtimeStatusRung.ts"])
  assert.deepEqual(filesWith("restingCardWins("), ["components/AwaitingBackgroundCard.tsx", "components/ChatView.tsx", "components/runtimeStatusRung.ts", "lib/restatedFences.ts"])
  // …and neither the shell nor the transcript decides that by `showsRestingCard`, which says the thread is at
  // rest on a fence, not that the card takes the slot. Elsewhere it stays what it is, the card's own
  // eligibility: the card's rendering (AwaitingBackgroundCard), the ladder, and restOf, which asks it only for the
  // fence the thread rests on. Pinned as an absence from the transcript path rather than a list of the files
  // allowed it, so a new reader of the card's eligibility elsewhere does not trip it.
  for (const file of [SHELL, "components/ChatView.tsx"]) assert.equal(sources.get(file)!.includes("showsRestingCard("), false, `${file} decides "the resting card states this" through restingCardWins, never showsRestingCard`)
  const chat = sources.get("components/ChatView.tsx")!
  assert.equal((chat.match(/<RuntimeStatusLadder\b/g) ?? []).length, 1, "the ladder is drawn by the slot alone")
  for (const file of surfaces) assert.equal((sources.get(file)!.match(/<RuntimeStatusSlot\b/g) ?? []).length, 1, `${file} mounts one status slot`)

  // An earlier page (lib/loadEarlier): fetched, checked and merged in one place.
  assert.deepEqual(filesWith("threadTranscriptEarlier("), ["api/contract.ts", "lib/loadEarlier.ts"])
  assert.deepEqual(filesWith("prependEarlierPage("), ["lib/loadEarlier.ts", "lib/transcriptPagination.ts"])

  // A thread's ops (lib/threadOps): nothing that lists them picks its own rows off the thread.
  assert.deepEqual(filesWith("mergeBackgroundShells("), ["lib/threadOps.ts"])
  for (const file of ["components/ChatView.tsx", "components/FocusRail.tsx", "components/threadWorkGroups.tsx", "components/MobileThreadActionsSheet.tsx", "components/QueueOpsSummary.tsx", "lib/queueOpsCounts.ts"]) {
    assert.doesNotMatch(sources.get(file)!, /\.watches\b/, `${file} reads its watches through lib/threadOps`)
  }
})

test("the prompt box takes its surface from the shell and has no way to be handed one", () => {
  const box = sources.get("components/ThreadComposerBox.tsx")!
  assert.match(box, /const \{ fileDrop \} = useThreadSurfaceBox\(\)/)
  assert.equal((box.match(/fileDrop=\{fileDrop\}/g) ?? []).length, 2, "both of its layouts hand the surface's zone to the box")
  // Outside a surface it throws rather than mounting without whatever the shell wires.
  assert.match(sources.get(SHELL)!, /if \(!box\) throw new Error\(/)
})

// WHAT EVERY MESSAGE IS HANDED KEEPS ITS IDENTITY WHILE ITS CONTENT DOES (lib/sameWhileEqual.ts). A
// value derived from the messages is a new object on every push, and as a prop of every message it
// re-rendered all of them: 114 renders over one scripted turn where 18 were needed. No test here can
// count a render, so this pins the places the count was won.
test("nothing handed to every message changes on a push that did not move it", () => {
  const shell = sources.get(SHELL)!
  assert.match(shell, /const openQuestions = useShared\(source\.openQuestions, replaceEqualDeep\)/, "the rows the board hands over are shared by content, once")
  assert.match(shell, /const fenceQuestions = useSameWhileEqual\(useFenceQuestions\(/)
  // The message asks whether the prompt box sends through the handle's own context, never the scope's.
  const sends = sources.get("lib/sendScope.tsx")!
  assert.match(sends.slice(sends.indexOf("export function usePromptBoxSends")), /^export function usePromptBoxSends\(\): boolean \{\n  const composer = useContext\(ComposerSendContext\)/)
  // And it is handed no thread: the board replaces that object on every delta, and the message never read it.
  const view = sources.get("components/ChatView.tsx")!
  const handed = view.slice(view.indexOf("export const ThreadMessage = memo("), view.indexOf("// Exported for the transcripts that are not a thread's own"))
  assert.ok(handed.length > 0)
  assert.doesNotMatch(handed, /\bthread=\{/)
})

// A THREAD'S LOADING STATE IS ONE COMPONENT (ThreadSkeleton.tsx). The pane, the drawer, the full-screen page,
// the transcript and the lazy chunk's fallback each drew a spinner of their own until 2026-12-01, and a change
// to "the thread's loader" reached three of the five. Since 2026-12-04 they draw the thread's own parts as
// placeholders where those parts will land, never a mark or a ring in the middle of the column.
test("every thread surface draws the thread's placeholders while it loads, and no loader of its own", () => {
  const surfaces = ["components/StandaloneThreadPage.tsx", "components/ThreadPane.tsx", "components/ThreadSheet.tsx", "components/lazySurfaces.tsx"]
  for (const file of surfaces) assert.match(sources.get(file)!, /<ThreadSkeleton\b/, `${file} draws ThreadSkeleton while its thread loads`)
  // The transcript's wait has the real header and prompt box around it, so it draws the conversation's part alone.
  assert.match(sources.get("components/ChatView.tsx")!, /<TranscriptSkeleton \/>/, "ChatView draws TranscriptSkeleton while the transcript loads")
  // So does a sub-agent's drawer, whose header and steer box are drawn before its transcript is read.
  assert.match(sources.get("components/SubAgentSheet.tsx")!, /<TranscriptSkeleton\b/, "SubAgentSheet draws TranscriptSkeleton while the transcript loads")
  // ChatView spins elsewhere (a running tool), so only the surfaces' own components are held to no ring at all.
  for (const file of surfaces) assert.doesNotMatch(sources.get(file)!, /animate-spin/, `${file} draws ThreadSkeleton, not a ring`)
})

// A BOARD'S LOADING STATE draws the board's own parts too (BoardSkeleton.tsx): the desktop's sidebar or a new
// project's centered prompt box, and the phone's rows. Until 2026-12-04 each drew the Frizz mark, 96px in the
// middle of the page and 64px between the phone's bars, and the add-project dialog drew it over its folders.
test("the board draws its placeholders while it loads", () => {
  assert.match(sources.get("App.tsx")!, /<FirstTaskSkeleton \/>/, "App draws the first-task screen's placeholder")
  assert.match(sources.get("App.tsx")!, /<SidebarSkeleton\b/, "App draws the sidebar's placeholder")
  assert.match(sources.get("App.tsx")!, /<StatusListSkeleton\b/, "App draws a status list's placeholder")
  assert.match(sources.get("components/MobileBoard.tsx")!, /<PhoneBoardSkeleton\b/, "the phone board draws its rows' placeholder")
})

// A SHEET'S LOADING STATE draws what the sheet will show (SheetSkeleton.tsx): a document's first blocks, a
// source file's first lines, the changelog's rows or a release's page. The sheets were the last waits to draw
// the Frizz mark, until 2026-12-04, and its loader went with them: nothing is left to draw it.
test("every sheet draws its own placeholders while it reads, and nothing draws the Frizz mark", () => {
  const mark = /\b(?:Frizz|Sheet)Loader\b/
  assert.deepEqual(production.filter((file) => mark.test(sources.get(file)!)), [], "no file names the mark's loader")
  const sheets: [file: string, placeholders: string[]][] = [
    ["components/ThreadDrawer.tsx", ["DocumentSkeleton"]],
    ["components/MarkdownDrawer.tsx", ["DocumentSkeleton", "SourceSkeleton", "PdfSkeleton"]],
    ["components/FileViewerPanel.tsx", ["DocumentSkeleton", "SourceSkeleton", "PdfSkeleton"]],
    ["components/ChangelogDrawer.tsx", ["ReleaseListSkeleton", "ReleasePageSkeleton"]],
    ["components/lazySurfaces.tsx", ["ChangelogSkeleton"]],
  ]
  for (const [file, placeholders] of sheets) {
    for (const placeholder of placeholders) assert.match(sources.get(file)!, new RegExp(`<${placeholder}\\b`), `${file} draws ${placeholder} while it reads`)
  }
})
