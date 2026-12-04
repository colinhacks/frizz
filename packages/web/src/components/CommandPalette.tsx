import type { ThreadView } from "@frizz/shared"
import { useEffect, useMemo, useRef, useState } from "react"
import { useSnapshot } from "valtio"
import { Command } from "cmdk"
import { Check, CheckCheck, FileText, Inbox, Keyboard, Megaphone, Plus, Search, Settings } from "lucide-react"
import { useNavigate } from "react-router"
import { openThreadFocused } from "../lib/threadPane.ts"
import { store, openNewThread, pushChangelogDrawer, pushDrawer, topThreadSlug, closeDrawersById } from "../store.ts"
import { rpc } from "../api/rpc.ts"
import { useBoard, useBoardThreads } from "../hooks.ts"
import { sortThreads, displayTitle, isActivelyRunning, lastActiveLabelAt, queued } from "../groups.ts"
import { Z_PALETTE } from "../lib/layers.ts"
import { ageSpan } from "../lib/activityTime.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { ModalSurface } from "./ui/ModalSurface.tsx"
import { SheetPresence, useDialogPhase } from "../lib/sheetMotion.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { sessionIndicatorFor } from "./Sidebar.tsx"
import { KeyHint } from "./Tooltip.tsx"
import { projectHref, projectSlug } from "../lib/base-path.ts"
import { railOrder } from "../lib/projectRail.ts"
import { markDoneFromList } from "../lib/mobileTriage.ts"
import { useProjectsList } from "../lib/projectsQueries.ts"
import { projectHint, shortcutHint } from "../lib/shortcuts.ts"
import { useShortcutContext } from "../lib/shortcutContext.ts"
import { searchDone, type DoneSearch } from "../lib/doneHistory.ts"

// Cmd+K palette: fuzzy-jump to any thread (matching title + slug, displaying title + status mark + age),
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
  // The launching project is served unprefixed, so its path names no slug; the board carries it.
  const currentProject = board?.projectSlug ?? projectSlug()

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
  const listRef = useRef<HTMLDivElement>(null)
  const doneSearch = useRef<DoneSearch | null>(null)
  const readMoreAtEnd = () => {
    const list = listRef.current
    if (list && doneSearch.current?.hasMore() && nearListEnd(list)) doneSearch.current.more()
  }
  useEffect(() => {
    if (!snap.showPalette || !search.trim()) return
    let frame = 0
    const timer = setTimeout(() => {
      // A page has landed and been drawn: read on if the list still ends in view.
      doneSearch.current = searchDone(search, () => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(readMoreAtEnd)
      })
    }, PALETTE_SEARCH_PAUSE_MS)
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      doneSearch.current?.cancel()
      doneSearch.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- readMoreAtEnd reads refs only
  }, [snap.showPalette, search])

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

  function jump(slug: string) {
    openThreadFocused(slug) // side drawer: chat, or the frizz doc for a never-spawned thread
  }

  return (
    // A modal dialog in Radix's layer stack (ui/ModalSurface), so it is the layer a drawer under it
    // defers to: the one Escape closes, the one that takes the pointer and the focus.
    <ModalSurface
      label="Command palette"
      returnsFocus={() => !ranCommand.current}
      leaving={phase === "leaving"}
      // `text-sm`: the app frame's type (App.tsx), which a portal to <body> leaves behind.
      className={`fixed inset-0 ${Z_PALETTE} flex items-start justify-center pt-[12vh] text-sm`}
    >
      {/* The scrim is a layer of its own, so it and the panel each fade once (ui/Overlay says why). */}
      <div aria-hidden data-sheet-phase={phase} onMouseDown={close} className="dialog-scrim absolute inset-0 bg-scrim-55 backdrop-blur-[1px]" />
      <Command
        label="Command palette"
        data-sheet-phase={phase}
        onTransitionEnd={onTransitionEnd}
        className="dialog-panel relative w-[560px] max-w-[92vw] overflow-hidden rounded-xl border border-border bg-panel shadow-2xl shadow-shadow-ink/50"
        // cmdk defaults to matching the DOM text; we drive matching via each item's `value` instead.
        filter={(value: string, query: string, _keywords?: string[]) => (value.toLowerCase().includes(query.toLowerCase()) ? 1 : 0)}
      >
        {/* Every group — search, Actions, Projects, Threads — shares one 16px left icon rail (16px from
            the modal's inner edge) and one label rail 10px past it, so the whole palette scans as one column. */}
        <div className="flex h-12 items-center gap-2.5 border-b border-border px-4">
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
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-muted-70"
          />
        </div>
        <Command.List ref={listRef} onScroll={readMoreAtEnd} data-scroll-view="one" className="max-h-[52vh] overflow-y-auto px-2 py-2">
          <Command.Empty className="px-4 py-8 text-center text-[13px] text-muted">No matches.</Command.Empty>

          <Command.Group heading="Actions" className="cmdk-group">
            {/* "Home" died with the Home view (the dispatch box is always visible on the queue);
                "New thread" opens the anywhere-modal. Queue remains as the way back from a status list. */}
            <Item value="new thread create home" onSelect={() => run(() => openNewThread())}>
              <ActionIcon><Plus size={14} /></ActionIcon>
              <span className="min-w-0 flex-1 truncate">New thread</span>
            </Item>
            <Item value="queue todos inbox pending" onSelect={() => run(() => { closeDrawersById(store.drawers.map((d) => d.id)); store.view = "todos" })}>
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
            <Item value="keyboard shortcuts keys help hotkeys" onSelect={() => run(() => (store.showShortcuts = true))}>
              <ActionIcon><Keyboard size={14} /></ActionIcon>
              <span className="min-w-0 flex-1 truncate">Keyboard shortcuts</span>
              <PaletteHint keys={shortcutHint("shortcuts", keys)} />
            </Item>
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

          {threads.length > 0 && (
            <Command.Group heading="Threads" className="cmdk-group">
              {threads.map((t) => (
                <Item
                  key={t.id}
                  value={`${displayTitle(t)} ${t.id}`}
                  onSelect={() => run(() => jump(t.id))}
                  dimmed={t.state === "archived"}
                  data-palette-thread={t.id}
                >
                  <PaletteThreadBody t={t} now={now} />
                </Item>
              ))}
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
  const age = !isActivelyRunning(t) || queued(t) ? ageSpan(lastActiveLabelAt(t), now) : null
  return (
    <>
      <span aria-hidden="true" className="flex h-4 w-4 shrink-0 items-center justify-center">
        {sessionIndicatorFor(t).node}
      </span>
      <span className="min-w-0 flex-1 truncate">{displayTitle(t)}</span>
      {age && <span className="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-muted-60">{age}</span>}
    </>
  )
}

function ActionIcon({ children }: { children: React.ReactNode }) {
  return (
    /* Half a pixel down onto the 13px/18px label's cap band (measured 2026-12-01 with ink-align.mjs:
       14px lucide icons sat 0.38–0.44px high in an h-8 row; +0.06 to +0.13px after). */
    <span aria-hidden="true" className="flex h-4 w-4 shrink-0 translate-y-[0.5px] items-center justify-center text-muted transition-colors group-data-[selected=true]:text-fg/80">
      {children}
    </span>
  )
}

/** A row's chord, at its right end; nothing where the chord does not work in this window. */
function PaletteHint({ keys }: { keys: string | null }) {
  return keys ? <KeyHint keys={keys} className="ml-auto shrink-0 pl-2 text-[11px]" /> : null
}

function Item({
  value,
  onSelect,
  children,
  current,
  dimmed,
  ...data
}: {
  value: string
  onSelect: () => void
  children: React.ReactNode
  current?: boolean
  dimmed?: boolean
  "data-palette-project"?: string
  "data-palette-thread"?: string
}) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      aria-current={current ? "page" : undefined}
      {...data}
      className={`group flex h-8 cursor-pointer select-none items-center gap-2.5 rounded-md px-2 text-[13px] leading-[18px] transition-colors data-[selected=true]:bg-hover-strong data-[selected=true]:text-fg ${
        dimmed ? "text-muted" : "text-fg/90"
      }`}
    >
      {children}
    </Command.Item>
  )
}
