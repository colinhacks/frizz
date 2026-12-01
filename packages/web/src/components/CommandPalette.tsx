import { useEffect, useRef, useState } from "react"
import { useSnapshot } from "valtio"
import { Command } from "cmdk"
import { Check } from "lucide-react"
import { useNavigate } from "react-router"
import { store, openThread, openNewThread, pushDrawer, topThreadSlug, closeDrawersById } from "../store.ts"
import { rpc } from "../api/rpc.ts"
import { useBoard, asThreads } from "../hooks.ts"
import { sortThreads, displayTitle } from "../groups.ts"
import { Z_PALETTE } from "../lib/layers.ts"
import { ModalSurface } from "./ui/ModalSurface.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { KeyHint } from "./Tooltip.tsx"
import { projectHref, projectSlug } from "../lib/base-path.ts"
import { railOrder } from "../lib/projectRail.ts"
import { markDoneFromList } from "../lib/mobileTriage.ts"
import { useProjectsList } from "../lib/projectsQueries.ts"
import { projectHint, shortcutHint } from "../lib/shortcuts.ts"
import { useShortcutContext } from "../lib/shortcutContext.ts"

// Cmd+K palette: fuzzy-jump to any thread (over title + slug, grouped like the sidebar), to any project,
// plus the common actions. cmdk owns the filtering; we set each item's `value` to the text we want matched.
//
// IT IS THE KEYBOARD'S WAY EVERYWHERE THE BROWSER KEEPS A CHORD (2026-11-30). In a tab ⌘1–⌘9 switch the
// browser's tabs and ⌘, opens its settings, so Frizz binds neither there (lib/shortcuts.ts); "Settings" and
// the Projects group here reach the same places from any window, and name the chord where it works.
export function CommandPalette() {
  const snap = useSnapshot(store)
  const board = useBoard()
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

  // Reset the query each time it opens so a stale filter never hides everything.
  useEffect(() => {
    if (!snap.showPalette) return
    setSearch("")
    ranCommand.current = false
  }, [snap.showPalette])

  if (!snap.showPalette) return null

  const threads = sortThreads(asThreads(board?.threads ?? []))
  // "Current thread" = the topmost open thread drawer (there is no nav selection anymore).
  const topSlug = snap.drawers.length ? [...snap.drawers].reverse().find((d) => d.kind === "thread")?.slug : undefined
  const selected = board?.threads.find((t) => t.id === topSlug)

  function close() {
    store.showPalette = false
  }

  function run(fn: () => void) {
    ranCommand.current = true
    fn()
    close()
  }

  function jump(slug: string) {
    openThread(slug) // side drawer: chat, or the frizz doc for a never-spawned thread
  }

  return (
    // A modal dialog in Radix's layer stack (ui/ModalSurface), so it is the layer a drawer under it
    // defers to: the one Escape closes, the one that takes the pointer and the focus.
    <ModalSurface
      label="Command palette"
      returnsFocus={() => !ranCommand.current}
      // `text-sm`: the app frame's type (App.tsx), which a portal to <body> leaves behind.
      className={`fixed inset-0 ${Z_PALETTE} flex items-start justify-center bg-scrim-50 pt-[12vh] text-sm`}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <Command
        label="Command palette"
        className="w-[560px] max-w-[92vw] rounded-lg border border-border bg-panel shadow-2xl overflow-hidden"
        // cmdk defaults to matching the DOM text; we drive matching via each item's `value` instead.
        filter={(value: string, query: string, _keywords?: string[]) => (value.toLowerCase().includes(query.toLowerCase()) ? 1 : 0)}
      >
        <Command.Input
          autoFocus
          // ModalSurface's own focus on open: over a modal phone drawer `autoFocus` alone loses the
          // focus back to the drawer.
          data-autofocus
          value={search}
          onValueChange={setSearch}
          placeholder="Jump to a thread or run a command…"
          className="w-full px-4 h-12 bg-transparent outline-none border-b border-border text-sm placeholder:text-muted"
        />
        <Command.List data-scroll-view="one" className="max-h-[52vh] overflow-y-auto py-1.5">
          <Command.Empty className="px-4 py-6 text-center text-sm text-muted">No matches.</Command.Empty>

          <Command.Group heading="Actions" className="cmdk-group">
            {/* "Home" died with the Home view (the dispatch box is always visible on the queue);
                "New thread" opens the anywhere-modal. Queue remains as the way back from a status list. */}
            <Item value="new thread create home" onSelect={() => run(() => openNewThread())}>
              New thread
            </Item>
            <Item value="queue todos inbox pending" onSelect={() => run(() => { closeDrawersById(store.drawers.map((d) => d.id)); store.view = "todos" })}>
              Queue
            </Item>
            <Item value="settings preferences open" onSelect={() => run(() => (store.showSettings = true))}>
              Settings
              <PaletteHint keys={shortcutHint("settings", keys)} />
            </Item>
            <Item value="keyboard shortcuts keys help hotkeys" onSelect={() => run(() => (store.showShortcuts = true))}>
              Keyboard shortcuts
              <PaletteHint keys={shortcutHint("shortcuts", keys)} />
            </Item>
            {selected && (
              <>
                <Item
                  value={`open details drawer doc ${displayTitle(selected)}`}
                  onSelect={() => run(() => { const t = topThreadSlug(); if (t) pushDrawer("doc", t) })}
                >
                  {/* "Open", honestly — closing the palette-pushed layer is Esc's job, not a toggle. */}
                  Open thread details
                </Item>
                <Item
                  value={`mark as done complete ${displayTitle(selected)}`}
                  // The list completion the phone's swipe uses (lib/mobileTriage.ts): the legacy
                  // `markComplete` this called did nothing on a session thread, and said nothing.
                  onSelect={() => run(() => void markDoneFromList(selected))}
                >
                  Mark “{displayTitle(selected)}” as done
                </Item>
                <Item
                  value={`mark read ${displayTitle(selected)}`}
                  onSelect={() => run(() => rpc.markRead({ slug: selected.id }).catch(() => {}))}
                >
                  Mark “{displayTitle(selected)}” read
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
                  <span className="truncate">{project.name}</span>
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
                <Item key={t.id} value={`${displayTitle(t)} ${t.id}`} onSelect={() => run(() => jump(t.id))}>
                  <span className="truncate">{displayTitle(t)}</span>
                  <span className="ml-auto shrink-0 text-[11px] text-muted-70">{t.id}</span>
                </Item>
              ))}
            </Command.Group>
          )}
        </Command.List>
      </Command>
    </ModalSurface>
  )
}

/** A row's chord, at its right end; nothing where the chord does not work in this window. */
function PaletteHint({ keys }: { keys: string | null }) {
  return keys ? <KeyHint keys={keys} className="ml-auto shrink-0 pl-2 text-[11px]" /> : null
}

function Item({ value, onSelect, children, current, ...data }: { value: string; onSelect: () => void; children: React.ReactNode; current?: boolean; "data-palette-project"?: string }) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      aria-current={current ? "page" : undefined}
      {...data}
      className="mx-1.5 px-2.5 py-1.5 rounded flex items-center gap-2 text-sm cursor-pointer data-[selected=true]:bg-panel-2 data-[selected=true]:text-fg text-muted"
    >
      {children}
    </Command.Item>
  )
}
