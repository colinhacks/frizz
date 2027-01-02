import type { ProjectCard, ThreadView } from "@frizz/shared"
import { matchesEveryWord, textHolds, threadNameHolds } from "@frizz/shared"
import { useEffect, useMemo, useRef, useState } from "react"
import { useSnapshot } from "valtio"
import { Command } from "cmdk"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Check, CheckCheck, FileText, Inbox, Keyboard, Megaphone, Plus, Search, Settings, X } from "lucide-react"
import { useNavigate } from "react-router"
import { openThreadFocused } from "../lib/threadPane.ts"
import { store, showToast, openNewThread, pushChangelogDrawer, pushDrawer, topThreadSlug, closeDrawersById } from "../store.ts"
import { rpc } from "../api/rpc.ts"
import { useBoard, useBoardThreads } from "../hooks.ts"
import { sortThreads, displayTitle, isActivelyRunning, lastActiveLabelAt, queued } from "../groups.ts"
import { Z_PALETTE } from "../lib/layers.ts"
import { ageSpan } from "../lib/activityTime.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { ModalSurface } from "./ui/ModalSurface.tsx"
import { SheetPresence, useDialogPhase } from "../lib/sheetMotion.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { atRestMark, doneMark, sessionIndicatorFor } from "./Sidebar.tsx"
import { KeyHint } from "./Tooltip.tsx"
import { projectHref, projectSlug } from "../lib/base-path.ts"
import { railOrder } from "../lib/projectRail.ts"
import { keyProject } from "../lib/threadKey.ts"
import { markDoneFromList } from "../lib/mobileTriage.ts"
import { useProjectsList } from "../lib/projectsQueries.ts"
import { projectHint, shortcutHint } from "../lib/shortcuts.ts"
import { useShortcutContext } from "../lib/shortcutContext.ts"
import { useVisibleHeight } from "../lib/keyboardInset.ts"
import { useBackClosesLayer } from "../lib/backDismiss.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { useTouchPrimary } from "../lib/touch.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { searchDone, type DoneSearch } from "../lib/doneHistory.ts"
import { openOlderSession, searchSessions, type OlderSessionHit, type SessionSearch } from "../lib/sessionHistory.ts"
import { requestMessageJump } from "../lib/messageJump.ts"
import { leadToMatch, searchMessages, type MessageHitRow, type MessageSearch } from "../lib/messageSearch.ts"
import { searchThreadsElsewhere, type ElsewhereThread, type ThreadSearch } from "../lib/threadSearch.ts"
import { elsewhereThread, elsewhereThreadHref, openThreadElsewhere } from "../lib/threadElsewhere.ts"
import { threadLinkHref } from "./AppLink.tsx"
import { isPlainLeftClick } from "../lib/standaloneThreadRoute.ts"
import { queueDestination } from "../lib/router.ts"

// Cmd+K palette: fuzzy-jump to any thread of any project (matching title + slug, displaying title + status mark + age),
// to any project, plus the common actions. cmdk owns the filtering; we set each item's `value` to the
// text we want matched so slugs stay searchable without ever being printed on screen.
//
// IT IS THE KEYBOARD'S WAY EVERYWHERE THE BROWSER KEEPS A CHORD (2026-11-30). In a tab ⌘1–⌘9 switch the
// browser's tabs and ⌘, opens its settings, so Frizz binds neither there (lib/shortcuts.ts); "Settings" and
// the Projects group here reach the same places from any window, and name the chord where it works.
//
// It comes and goes as every dialog does (lib/sheetMotion useDialogPhase), so it is drawn inside a
// <SheetPresence>, and each opening is a fresh mount: an empty query, nothing run yet.
/** How long the palette's query must stand before the server is searched for older Done threads. */
const PALETTE_SEARCH_PAUSE_MS = 200
/** How near the list's end its scroll must come before the next page of older matches is read: eight
 *  32px rows, so the page has usually landed before the last row shows. */
const PALETTE_MORE_SLACK_PX = 256

/** The cmdk keyword an older session's row carries, so the filter matches its title word by word, as the
 *  server found it (lib/sessionHistory.ts), rather than as one run of text. */
const OLDER_SESSION = "older-session"

/** The cmdk keyword a message row carries. The server matched it on words the row does not show whole, so
 *  the filter passes it as it came. */
const MESSAGE_HIT = "message-hit"

/** Whether a list is scrolled to within PALETTE_MORE_SLACK_PX of its end, or is too short to scroll. */
export function nearListEnd(list: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">): boolean {
  return list.scrollTop + list.clientHeight >= list.scrollHeight - PALETTE_MORE_SLACK_PX
}

export function CommandPalette() {
  const { showPalette } = useSnapshot(store)
  return <SheetPresence>{showPalette && <PaletteDialog />}</SheetPresence>
}

function PaletteDialog() {
  const snap = useSnapshot(store)
  // A launcher: open on the first frame, and gone at once, so it never fades over what a command opened
  // (lib/sheetMotion useDialogPhase `animated`).
  const { phase, drawn, onTransitionEnd } = useDialogPhase(true, { animated: false })
  const board = useBoard()
  const boardThreads = useBoardThreads()
  const now = useNowMs()
  const [search, setSearch] = useState("")
  const navigate = useNavigate()
  const keys = useShortcutContext()
  // THE RAIL'S LIST, IN THE RAIL'S ORDER (ProjectRail.tsx, lib/projectRail.ts railOrder), so the palette's
  // projects read top to bottom as the squares do. A project whose directory is gone is left out, as the
  // crumb's menu leaves it out (ProjectCrumb.tsx): the grid is where one is reopened or forgotten.
  const projectList = useProjectsList()
  const ordered = railOrder(projectList.data ?? [])
  // A result can be any project's, so each wears its project's square (RowProject).
  const bySlug = useMemo(() => new Map((projectList.data ?? []).map((project) => [project.slug, project])), [projectList.data])
  // The launching project is served unprefixed, so its path names no slug; the board carries it.
  const currentProject = board?.projectSlug ?? projectSlug()
  // ON A PHONE the palette hangs from the top of the screen, and its list ends where the keyboard begins:
  // the keyboard shrinks only the visual viewport (lib/keyboardInset.ts), so a list sized in `vh` ran on
  // under it, as AddProjectDialog's folder browser does not.
  const touch = useTouchPrimary()
  const readAndAnswer = useReadAndAnswerHost() !== null
  const phone = useIsMobile()
  const visibleHeight = useVisibleHeight(touch && snap.showPalette)

  // Whether this opening ended by RUNNING something. Escape and a press on the scrim hand the focus
  // back to where ⌘K was pressed (ui/ModalSurface); a command decides the focus for itself, and a jump
  // to a thread leaves it on the page.
  const ranCommand = useRef(false)

  // Not keyed on whether it is open: while it fades out it still shows what it showed.
  const threads = useMemo(() => sortThreads(boardThreads), [boardThreads])

  // THE BOARD HOLDS ONLY THE NEWEST DONE THREADS (lib/doneHistory.ts), so a search also asks the server
  // for the older ones it matches, a page at a time from the window's edge. They land on the board, where
  // the filter below finds them like any other row. A pause in typing first, so a word is one read and not
  // one per letter, and a query typed over stops reading. Past the first page, the next is read as the
  // list nears its end, by scroll or by the arrow keys (cmdk scrolls the selected row into view), or at
  // once while the matches so far do not fill the list. A broad query reads only what is scrolled to, and
  // every match is still reachable (Pullfrog on #224).
  //
  // THE OPERATOR'S OWN TERMINAL SESSIONS OLDER THAN THE BOARD'S DAY are searched the same way, by title
  // (lib/sessionHistory.ts), and listed under the board's threads. They are not on the board until one is
  // picked, so they are rows of their own rather than board rows the filter finds. The last query's rows
  // stay until the next one's first page lands, filtered by the new query meanwhile, so typing on does
  // not blank the group.
  //
  // EVERY OTHER PROJECT IS SEARCHED TOO, from whichever page (maintainer 2026-12-23): on a project's page each of
  // these reads has a second half, the other open projects', and the page's own matches are listed before
  // them (lib/searchScopes.ts). Their threads are on no board this page holds, so they are rows of their own.
  // With nothing typed the list is the page's own threads.
  //
  // WHAT WAS SAID IN A THREAD, when transcript search is on (Settings.transcriptSearch, lib/messageSearch.ts):
  // the threads whose messages match, under everything matched by name, each with the words around its best
  // match. Paged as the older sessions are, and kept the same way while the next query's first page is read.
  const listRef = useRef<HTMLDivElement>(null)
  const doneSearch = useRef<DoneSearch | null>(null)
  const sessionSearch = useRef<SessionSearch | null>(null)
  const messageSearch = useRef<MessageSearch | null>(null)
  const threadSearch = useRef<ThreadSearch | null>(null)
  const [elsewhereHits, setElsewhereHits] = useState<ElsewhereThread[]>([])
  // The query the other projects' names have been searched for. Until it is the one typed, an empty list is not
  // yet an answer, so it does not say "No matches."
  const [answered, setAnswered] = useState("")
  const [olderHits, setOlderHits] = useState<OlderSessionHit[]>([])
  const [messageHits, setMessageHits] = useState<MessageHitRow[]>([])
  const settings = useQuery({ queryKey: ["settingsGet"], queryFn: () => rpc.settingsGet(), placeholderData: keepPreviousData })
  const messagesOn = settings.data?.transcriptSearch === true
  const readMoreAtEnd = () => {
    const list = listRef.current
    if (!list || !nearListEnd(list)) return
    if (doneSearch.current?.hasMore()) doneSearch.current.more()
    if (threadSearch.current?.hasMore()) threadSearch.current.more()
    if (sessionSearch.current?.hasMore()) sessionSearch.current.more()
    if (messageSearch.current?.hasMore()) messageSearch.current.more()
  }
  useEffect(() => {
    if (!snap.showPalette || !search.trim()) {
      setElsewhereHits([])
      setOlderHits([])
      setMessageHits([])
      return
    }
    if (!messagesOn) setMessageHits([])
    let frame = 0
    // A page has landed and been drawn: read on if the list still ends in view.
    const readOnWhenDrawn = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(readMoreAtEnd)
    }
    const timer = setTimeout(() => {
      doneSearch.current = searchDone(search, readOnWhenDrawn)
      threadSearch.current = searchThreadsElsewhere(search, (hits) => {
        setElsewhereHits(hits)
        setAnswered(search)
        readOnWhenDrawn()
      }, (input) => rpc.searchThreads(input))
      if (!threadSearch.current) setAnswered(search)
      sessionSearch.current = searchSessions(search, (hits) => {
        setOlderHits(hits)
        readOnWhenDrawn()
      })
      if (messagesOn) {
        messageSearch.current = searchMessages(search, (hits) => {
          setMessageHits(hits)
          readOnWhenDrawn()
        })
      }
    }, PALETTE_SEARCH_PAUSE_MS)
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      doneSearch.current?.cancel()
      doneSearch.current = null
      threadSearch.current?.cancel()
      threadSearch.current = null
      sessionSearch.current?.cancel()
      sessionSearch.current = null
      messageSearch.current?.cancel()
      messageSearch.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- readMoreAtEnd reads refs only
  }, [snap.showPalette, search, messagesOn])

  if (!drawn) return null

  // "Current thread" = the topmost open thread drawer (there is no nav selection anymore).
  const topSlug = snap.drawers.length ? [...snap.drawers].reverse().find((d) => d.kind === "thread")?.slug : undefined
  const selected = boardThreads.find((t) => t.id === topSlug)

  function close() {
    store.showPalette = false
  }

  function run(fn: () => void) {
    ranCommand.current = true
    fn()
    close()
  }

  // The pane, or on a phone a drawer; another project's thread on that project's page. A message hit opens its
  // thread on the message that matched (lib/messageJump), under the id that page has for it.
  function jump(id: string, sourceId?: string) {
    const elsewhere = elsewhereThread(id)
    if (sourceId) requestMessageJump(elsewhere?.slug ?? id, sourceId)
    if (elsewhere) openThreadElsewhere(elsewhere)
    else openThreadFocused(id)
  }

  function hrefOf(id: string): string {
    const elsewhere = elsewhereThread(id)
    return elsewhere ? elsewhereThreadHref(elsewhere) : threadLinkHref(id)
  }

  // An older session is put on its board first, then opened as any thread is once the board has it.
  function openOlder(hit: OlderSessionHit, sourceId?: string) {
    openOlderSession(hit).then(
      (id) => jump(id, sourceId),
      (error: unknown) => showToast(error instanceof Error ? error.message : "Couldn't open that session"),
    )
  }

  function openMessage(hit: MessageHitRow, olderSession: MessageHitRow["olderSession"]) {
    if (olderSession) openOlder({ ...olderSession, project: hit.project, scope: hit.scope, key: hit.key }, hit.sourceId)
    else jump(hit.key, hit.sourceId)
  }

  // A hit the board has taken since (opened here, or fresh again) is the Threads group's row now.
  const onBoard = new Set(boardThreads.map((t) => t.id))
  const older = olderHits.filter((hit) => !onBoard.has(hit.key))
  // A thread already listed by its name is not listed again for its messages.
  const byId = new Map(boardThreads.map((t) => [t.id, t]))
  const olderListed = new Set(older.filter((hit) => matchesEveryWord(`${hit.title} ${hit.id}`, search)).map((hit) => hit.key))
  const messages = messageHits.filter((hit) => {
    const t = byId.get(hit.key)
    if (t) return !threadNameHolds(t, search)
    // Another project's thread is in its page of names whether or not that page has been read.
    if (hit.project && !hit.olderSession) return !textHolds(`${hit.title} ${hit.slug}`, search)
    return !olderListed.has(hit.key)
  })
  // Whose a row is, when the list can hold several projects': on All projects, and in a search from a project's
  // page, where a machine with one project has nothing to tell apart.
  const mixed = search.trim() !== "" && ordered.some((project) => project.slug !== currentProject)
  const ownerOf = (id: string) => keyProject(id) ?? (mixed ? currentProject : undefined)

  return (
    // A modal dialog in Radix's layer stack (ui/ModalSurface), so it is the layer a drawer under it
    // defers to: the one Escape closes, the one that takes the pointer and the focus.
    <ModalSurface
      label="Command palette"
      returnsFocus={() => !ranCommand.current}
      leaving={phase === "leaving"}
      // `text-sm`: the app frame's type (App.tsx), which a portal to <body> leaves behind.
      className={`fixed inset-0 ${Z_PALETTE} flex items-start justify-center pt-[12vh] text-sm phone:px-3 phone:pt-[calc(env(safe-area-inset-top)+12px)]`}
    >
      {/* The scrim is a layer of its own, so it and the panel each fade once (ui/Overlay says why). */}
      <div aria-hidden data-sheet-phase={phase} onMouseDown={close} className="dialog-scrim absolute inset-0 bg-scrim-55 backdrop-blur-[1px]" />
      <PaletteBackEntry onClose={close} />
      <Command
        label="Command palette"
        data-sheet-phase={phase}
        onTransitionEnd={onTransitionEnd}
        className="dialog-panel relative w-[560px] max-w-[92vw] phone:w-full phone:max-w-none overflow-hidden rounded-xl border border-border bg-panel shadow-2xl shadow-shadow-ink/50"
        // cmdk defaults to matching the DOM text; we drive matching via each item's `value` instead.
        // An older session's row matches by every word, as the server matched it (OLDER_SESSION).
        filter={(value: string, query: string, keywords?: string[]) =>
          keywords?.includes(MESSAGE_HIT) ? 1
            : (keywords?.includes(OLDER_SESSION) ? matchesEveryWord(value, query) : textHolds(value, query)) ? 1 : 0}
      >
        {/* Every group — search, Actions, Projects, Threads — shares one 16px left icon rail (16px from
            the modal's inner edge) and one label rail 10px past it, so the whole palette scans as one column. */}
        {/* A TAP ON A PHONE'S FIELD ROW TAKES THE LIST TO ITS TOP: the status bar's tap, which iOS gives only to
            the page's own scroll and never to this list's, as a tap on a thread's header does for its
            conversation (lib/transcriptTop). The field still takes the tap's focus. */}
        <div
          className="flex h-12 items-center gap-2.5 border-b border-border px-4"
          onClick={phone ? () => listRef.current?.scrollTo({ top: 0, behavior: "smooth" }) : undefined}
        >
          {/* Half a pixel down onto the 14px input placeholder's cap band (measured 2026-12-01 with ink-align.mjs:
              -0.69px before, within ±0.25px after). */}
          <span aria-hidden="true" className="flex h-4 w-4 shrink-0 translate-y-[0.5px] items-center justify-center text-muted-70">
            <Search size={15} />
          </span>
          <Command.Input
            autoFocus
            // ModalSurface's own focus on open: over a modal phone drawer `autoFocus` alone loses the
            // focus back to the drawer.
            data-autofocus
            value={search}
            onValueChange={setSearch}
            placeholder="Jump to a thread or run a command…"
            // 16px on a phone, below which iOS zooms the page into a focused field.
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-muted-70 phone:text-[16px]"
          />
          {phone && (
            // THE PHONE'S WAY OUT. Back closes the palette too (PaletteBackEntry), but an iPhone's home-screen
            // app has no Back, and the open list leaves no scrim to tap. The × the phone's New thread sheet
            // closes by: the palette is a layer dismissed, not a page stepped back from (maintainer 2026-12-08). Measured at 375 and 390px with ink-align.mjs,
            // 2026-12-08: `-mr-[15px]` stands its ink 18.75px in from the right edge, as the glass's is from the
            // left; `-ml-[22px]` reaches its 44px target 12px back over the field, which still ends 4.75px of
            // ink short of the ×, so the 16px placeholder fits whole on a 375px phone; half a pixel down puts
            // its ink on the placeholder's cap band (-0.50px before).
            <button
              type="button"
              aria-label="Close"
              data-palette-close=""
              onClick={(e) => {
                e.stopPropagation()
                close()
              }}
              className="-ml-[22px] -mr-[15px] flex size-11 shrink-0 items-center justify-center rounded-full text-fg/85 outline-none active:bg-hover focus-visible:bg-hover"
            >
              <X size={18} strokeWidth={2} className="translate-y-[0.5px]" />
            </button>
          )}
        </div>
        {/* On a phone, the list ends where the keyboard begins: what the visual viewport leaves, less the gap
            above the palette (12px), its field (48px) and as much again below. */}
        <Command.List ref={listRef} onScroll={readMoreAtEnd} data-scroll-view="one" className="max-h-[52vh] overflow-y-auto overscroll-contain px-2 py-2"
          style={touch && visibleHeight ? { maxHeight: `calc(${visibleHeight}px - env(safe-area-inset-top) - 72px)` } : undefined}
        >
          <Command.Empty className="px-4 py-8 text-center text-[13px] text-muted">{answered === search ? "No matches." : "\u00a0"}</Command.Empty>

          <Command.Group heading="Actions" className="cmdk-group">
            {/* "Home" died with the Home view (the dispatch box is always visible on the queue);
                "New thread" opens the anywhere-modal. Queue remains as the way back from a status list. */}
            <Item value="new thread create home" onSelect={() => run(() => openNewThread({ typing: !readAndAnswer }))}>
              {/* The plus's ink fills its box's middle, so at the phone's 15px rows the shared half pixel sets it
                  0.75px low (real 2x, 2026-12-07); lifted 0.5px there, it reads +0.25px. */}
              <ActionIcon><Plus size={14} className="phone:-translate-y-[0.5px]" /></ActionIcon>
              <span className="min-w-0 flex-1 truncate">New thread</span>
            </Item>
            <Item value="queue todos inbox pending" href={queueDestination("/")} onSelect={() => run(() => { closeDrawersById(store.drawers.map((d) => d.id)); store.view = "todos" })}>
              <ActionIcon><Inbox size={14} /></ActionIcon>
              <span className="min-w-0 flex-1 truncate">Queue</span>
            </Item>
            <Item value="settings preferences open" onSelect={() => run(() => (store.showSettings = true))}>
              <ActionIcon><Settings size={14} /></ActionIcon>
              <span className="min-w-0 flex-1 truncate">Settings</span>
              <PaletteHint keys={shortcutHint("settings", keys)} />
            </Item>
            {/* The megaphone's ink sits low in its box: lifted 0.25px, it reads with its neighbors (+0.13px). */}
            <Item value="changelog release notes what's new updates version" onSelect={() => run(() => pushChangelogDrawer())}>
              <ActionIcon><Megaphone size={14} className="-translate-y-[0.25px]" /></ActionIcon>
              <span className="min-w-0 flex-1 truncate">Changelog</span>
            </Item>
            {/* Not on a phone, which has no keys to press. */}
            {!phone && (
              <Item value="keyboard shortcuts keys help hotkeys" onSelect={() => run(() => (store.showShortcuts = true))}>
                <ActionIcon><Keyboard size={14} /></ActionIcon>
                <span className="min-w-0 flex-1 truncate">Keyboard shortcuts</span>
                <PaletteHint keys={shortcutHint("shortcuts", keys)} />
              </Item>
            )}
            {selected && (
              <>
                <Item
                  value={`open details drawer doc ${displayTitle(selected)}`}
                  onSelect={() => run(() => { const t = topThreadSlug(); if (t) pushDrawer("doc", t) })}
                >
                  <ActionIcon><FileText size={14} /></ActionIcon>
                  {/* "Open", honestly — closing the palette-pushed layer is Esc's job, not a toggle. */}
                  <span className="min-w-0 flex-1 truncate">Open thread details</span>
                </Item>
                <Item
                  value={`mark as done complete ${displayTitle(selected)}`}
                  // The list completion the phone's swipe uses (lib/mobileTriage.ts): the legacy
                  // `markComplete` this called did nothing on a session thread, and said nothing.
                  onSelect={() => run(() => void markDoneFromList(selected))}
                >
                  <ActionIcon><Check size={14} /></ActionIcon>
                  <span className="min-w-0 flex-1 truncate">Mark “{displayTitle(selected)}” as done</span>
                </Item>
                <Item
                  value={`mark read ${displayTitle(selected)}`}
                  onSelect={() => run(() => rpc.markRead({ slug: selected.id }).catch(() => {}))}
                >
                  <ActionIcon><CheckCheck size={14} /></ActionIcon>
                  <span className="min-w-0 flex-1 truncate">Mark “{displayTitle(selected)}” read</span>
                </Item>
              </>
            )}
          </Command.Group>

          {ordered.some((project) => !project.stale) && (
            <Command.Group heading="Projects" className="cmdk-group">
              {ordered.map((project, position) => project.stale ? null : (
                <Item
                  key={project.id}
                  value={`project ${project.name} ${project.slug}`}
                  href={projectHref(project.slug)}
                  onSelect={() => run(() => { if (project.slug !== currentProject) navigate(projectHref(project.slug)) })}
                  data-palette-project={project.slug}
                  current={project.slug === currentProject}
                >
                  <ProjectSquare project={project} size={16} />
                  <span className="min-w-0 truncate">{project.name}</span>
                  {/* The project this page shows, as the crumb's menu marks it. */}
                  {project.slug === currentProject ? <Check aria-label="Current project" size={13} className="shrink-0 text-fg/70" /> : null}
                  {/* Its position in the rail, which is the chord: ⌘1 for the first square. */}
                  <PaletteHint keys={projectHint(position, keys)} />
                </Item>
              ))}
            </Command.Group>
          )}

          {threads.length + elsewhereHits.length > 0 && (
            <Command.Group heading="Threads" className="cmdk-group">
              {threads.map((t) => (
                <Item
                  key={t.id}
                  value={`${displayTitle(t)} ${t.id}`}
                  href={threadLinkHref(t.id)}
                  onSelect={() => run(() => jump(t.id))}
                  dimmed={t.state === "archived"}
                  data-palette-thread={t.id}
                >
                  <PaletteThreadBody t={t} now={now} />
                  <RowProject slug={ownerOf(t.id)} bySlug={bySlug} />
                </Item>
              ))}
              {elsewhereHits.map(({ key, thread }) => (
                <Item
                  key={key}
                  value={`${displayTitle(thread)} ${key}`}
                  href={hrefOf(key)}
                  onSelect={() => run(() => jump(key))}
                  dimmed={thread.state === "archived"}
                  data-palette-thread={key}
                >
                  <PaletteThreadBody t={thread} now={now} />
                  <RowProject slug={ownerOf(key)} bySlug={bySlug} />
                </Item>
              ))}
            </Command.Group>
          )}

          {older.length > 0 && (
            <Command.Group heading="Older sessions" className="cmdk-group">
              {older.map((hit) => (
                <Item
                  key={hit.key}
                  value={`${hit.title} ${hit.id}`}
                  keywords={[OLDER_SESSION]}
                  onSelect={() => run(() => openOlder(hit))}
                  data-palette-session={hit.key}
                >
                  {/* The mark an outside session wears on the board once it is there: at rest. */}
                  <MarkSlot>{atRestMark()}</MarkSlot>
                  <span className="min-w-0 flex-1 truncate">{hit.title}</span>
                  <PaletteAge at={hit.modifiedAt} now={now} />
                  <RowProject slug={ownerOf(hit.key)} bySlug={bySlug} />
                </Item>
              ))}
            </Command.Group>
          )}

          {messages.length > 0 && (
            <Command.Group heading="Messages" className="cmdk-group">
              {messages.map((hit) => {
                const t = byId.get(hit.key)
                const olderSession = !t && hit.olderSession ? hit.olderSession : undefined
                return (
                  <Item
                    key={hit.key}
                    value={`message ${hit.key}`}
                    keywords={[MESSAGE_HIT]}
                    href={olderSession ? undefined : hrefOf(hit.key)}
                    onSelect={() => run(() => openMessage(hit, olderSession))}
                    dimmed={t ? t.state === "archived" : hit.archived === true}
                    tall
                    data-palette-message={hit.key}
                  >
                    <PaletteMessageBody hit={hit} t={t} now={now} />
                    {/* On the title's line, as the mark is, so every row's square is in one column. */}
                    <RowProject slug={ownerOf(hit.key)} bySlug={bySlug} className="mt-px phone:mt-0.5" />
                  </Item>
                )
              })}
            </Command.Group>
          )}
        </Command.List>
      </Command>
    </ModalSurface>
  )
}

/** The body of a thread row in ⌘K: sidebar status mark, truncating title, and compact rest age — never the raw slug. */
export function PaletteThreadBody({ t, now }: { t: ThreadView; now: number }) {
  // Match Sidebar's rest-age rule: spinning threads omit the timestamp because the spinner
  // is the reading; rested and queued threads carry the compact relative span.
  const at = !isActivelyRunning(t) || queued(t) ? lastActiveLabelAt(t) : undefined
  return (
    <>
      <MarkSlot>{sessionIndicatorFor(t).node}</MarkSlot>
      <span className="min-w-0 flex-1 truncate">{displayTitle(t)}</span>
      <PaletteAge at={at} now={now} />
    </>
  )
}

/** A message row: the thread as the Threads group draws it, over the words around its best match. The mark
 *  sits on the title's line, not between the two. */
function PaletteMessageBody({ hit, t, now }: { hit: MessageHitRow; t: ThreadView | undefined; now: number }) {
  return (
    <>
      <MarkSlot className="mt-px phone:mt-0.5">{t ? sessionIndicatorFor(t).node : hit.archived ? doneMark() : atRestMark()}</MarkSlot>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline">
          <span className="min-w-0 flex-1 truncate">{t ? displayTitle(t) : hit.title}</span>
          <PaletteAge at={hit.at} now={now} />
        </span>
        <MarkedSnippet snippet={hit.snippet} />
      </span>
    </>
  )
}

/** The words around a match, on one line from just before it, the matched words in the title's ink. */
function MarkedSnippet({ snippet: whole }: { snippet: MessageHitRow["snippet"] }) {
  const snippet = leadToMatch(whole)
  const parts: React.ReactNode[] = []
  let at = 0
  for (const [start, end] of snippet.marks) {
    if (start < at || end > snippet.text.length) continue
    if (start > at) parts.push(snippet.text.slice(at, start))
    parts.push(<span key={start} className="text-fg/90">{snippet.text.slice(start, end)}</span>)
    at = end
  }
  if (at < snippet.text.length) parts.push(snippet.text.slice(at))
  return <span className="truncate text-[12px] leading-4 text-muted-70 phone:text-[13px] phone:leading-[18px]">{parts}</span>
}

/** A row's compact rest age at its right end; nothing without an instant. */
function PaletteAge({ at, now }: { at: string | undefined; now: number }) {
  const age = at ? ageSpan(at, now) : null
  return age ? <span className="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-muted-60">{age}</span> : null
}

/** WHOSE THREAD A RESULT IS: its project's square, the mark the all-projects board's rows wear on the desktop
 *  (ConsoleSidebar RowSquare) and the phone (MobileBoard). It ends the row rather than leading it, so the marks
 *  and titles keep the palette's two rails. None without a `slug`: a list that is all one project's. */
export function RowProject({ slug, bySlug, className = "" }: { slug: string | undefined; bySlug: ReadonlyMap<string, ProjectCard>; className?: string }) {
  if (!slug) return null
  const project = bySlug.get(slug)
  // A project the list has not named yet holds the square's place, so the ages stay in one column.
  return (
    <span data-palette-row-project={slug} title={project?.name ?? slug} className={`flex h-4 w-4 shrink-0 items-center ${className}`}>
      {project ? <ProjectSquare project={project} size={16} /> : null}
    </span>
  )
}

/** A thread row's status mark. It sits on the phone's 15px rows as drawn: under Chrome at a real 2x
 *  (`--force-device-scale-factor=2`, sans, 2026-12-07) it reads 0.00px off the title's cap band, where a
 *  0.75px nudge fitted under an emulated scale read 1.00px low. */
function MarkSlot({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <span aria-hidden="true" className={`flex h-4 w-4 shrink-0 items-center justify-center ${className}`}>{children}</span>
}

function ActionIcon({ children }: { children: React.ReactNode }) {
  return (
    /* Half a pixel down onto the 13px/18px label's cap band (measured 2026-12-01 with ink-align.mjs:
       14px lucide icons sat 0.38–0.44px high in an h-8 row; +0.06 to +0.13px after). The phone's 15px rows
       keep it: a 0.75px nudge fitted there under an emulated scale read up to 0.75px low at a real 2x. */
    <span aria-hidden="true" className="flex h-4 w-4 shrink-0 translate-y-[0.5px] items-center justify-center text-muted transition-colors group-data-[selected=true]:text-fg/80">
      {children}
    </span>
  )
}

/** A row's chord, at its right end; nothing where the chord does not work in this window. */
/** A row's key chord. Not on a phone, which has no keys to press. */
function PaletteHint({ keys }: { keys: string | null }) {
  const phone = useIsMobile()
  return keys && !phone ? <KeyHint keys={keys} className="ml-auto shrink-0 pl-2 text-[11px]" /> : null
}

/** BACK CLOSES THE PALETTE on a phone, as it does every other phone layer (lib/backDismiss.ts): with no
 *  history entry of its own, Back left the board under it. Mounted with the palette, so its entry is. */
function PaletteBackEntry({ onClose }: { onClose: () => void }) {
  useBackClosesLayer(useIsMobile(), false, onClose)
  return null
}

// The row's own box: the item's when it is a plain action, the link's when the item is a link (Item).
const ITEM_BODY = "flex items-center gap-2.5 px-2"
// A two-line row's, padded rather than sized, so the whole row is the link.
const ITEM_BODY_TALL = "flex items-start gap-2.5 px-2 py-1.5 phone:py-2"

function Item({
  value,
  onSelect,
  href,
  children,
  current,
  dimmed,
  keywords,
  tall,
  ...data
}: {
  value: string
  onSelect: () => void
  /** Where `onSelect` takes the page, for an item that opens a thread or a project: the row is then a
   *  link, so ⌘-click or a middle click opens it in a new tab and leaves the palette as it was. */
  href?: string
  children: React.ReactNode
  current?: boolean
  dimmed?: boolean
  keywords?: string[]
  /** Two lines, a message row's: the items sit at the top rather than the middle. */
  tall?: boolean
  "data-palette-project"?: string
  "data-palette-thread"?: string
  "data-palette-session"?: string
  "data-palette-message"?: string
}) {
  return (
    <Command.Item
      value={value}
      keywords={keywords}
      onSelect={onSelect}
      aria-current={current ? "page" : undefined}
      {...data}
      // A finger's 44px on a phone, at the phone's list type.
      className={`group flex cursor-pointer select-none rounded-md text-[13px] leading-[18px] transition-colors phone:text-[15px] phone:leading-5 data-[selected=true]:bg-hover-strong data-[selected=true]:text-fg ${
        tall ? "" : "h-8 items-center phone:h-11"
      } ${href ? "" : tall ? ITEM_BODY_TALL : ITEM_BODY} ${dimmed ? "text-muted" : "text-fg/90"}`}
    >
      {href ? (
        // The link fills the row, so the whole row is a link. A plain click goes on up to the item, whose
        // onSelect is the palette's (and the keyboard's) way in; any other click is the browser's alone.
        <a
          href={href}
          tabIndex={-1}
          draggable={false}
          onClick={(event) => {
            if (isPlainLeftClick(event)) event.preventDefault()
            else event.stopPropagation()
          }}
          className={`h-full min-w-0 flex-1 ${tall ? ITEM_BODY_TALL : ITEM_BODY}`}
        >
          {children}
        </a>
      ) : children}
    </Command.Item>
  )
}
