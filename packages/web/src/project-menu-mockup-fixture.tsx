import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ArrowUpRight, Check } from "lucide-react"
import type { ProjectCard } from "@frizz/shared"
import "./styles.css"

// MOCKUP SHEET — ONE PROJECT MENU FOR THE PROJECT PAGE'S BREADCRUMB AND THE CONSOLE'S CHIP.
//
// Not shipped UI and not a test. The maintainer, 2026-12-08: "The project dropdown in the breadcrumb looks
// totally different on the project sidebar versus the all projects console. They should be identical. We
// don't need to pin all projects at the top. It can scroll along with everything else."
//
// Each frame is the real status row and prompt box (the status-row fixture's stubs), with the proposed menu
// drawn open under the real trigger. The project list and icons come from `window.__MOCK_PROJECTS` and
// `window.__MOCK_ICONS` when the page that loads this sets them, and a short generic list otherwise.
//
//   nubx vite --port 5961 --strictPort   (from packages/web), then
//   http://localhost:5961/project-menu-mockup-fixture.html

declare global {
  interface Window {
    __MOCK_PROJECTS?: ProjectCard[]
    __MOCK_ICONS?: Record<string, string>
    __MOCK_BEFORE?: { project?: string; console?: string }
  }
}

document.documentElement.dataset.font = "sans"
document.documentElement.dataset.theme = "dark"

const generic = ["frizz", "nub", "zod", "pullfrog", "reylo", "kyber"].map((slug) => ({ id: `id-${slug}`, slug, name: slug, iconStatus: "none" }))
const projects = (window.__MOCK_PROJECTS ?? generic).map((p) => ({
  path: `/Users/colin/Documents/${p.slug}`,
  lastOpenedAt: "2026-12-01T00:00:00.000Z",
  ...p,
  stale: false,
})) as unknown as ProjectCard[]
const icons = window.__MOCK_ICONS ?? {}

// Every square asks `/_frizz/project-icon?id=…`; a one-file page has no server, so the picture is swapped in
// as the attribute or property is set.
function iconFor(value: string): string {
  if (!value.includes("/_frizz/project-icon")) return value
  const id = new URL(value, location.href).searchParams.get("id") ?? ""
  return icons[id] ?? value
}
const setAttribute = Element.prototype.setAttribute
Element.prototype.setAttribute = function (name: string, value: string) {
  return setAttribute.call(this, name, name === "src" && typeof value === "string" ? iconFor(value) : value)
}
const srcDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!
Object.defineProperty(HTMLImageElement.prototype, "src", {
  ...srcDescriptor,
  set(value: string) {
    srcDescriptor.set!.call(this, iconFor(String(value)))
  },
})

const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const url = new URL(requestUrl, window.location.href)
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
  if (url.pathname.endsWith("/_frizz/control/status")) return json({ protocol: 1, state: "ready", updateRestart: true })
  if (url.pathname.endsWith("/_frizz/rpc/runtimeDownloadChips")) return json({ result: [] })
  if (url.pathname.endsWith("/_frizz/rpc/quota")) return json({ result: {} })
  if (url.pathname.endsWith("/_frizz/rpc/authStatus")) return json({ result: { claude: "authed", codex: "authed", emails: {} } })
  if (url.pathname.endsWith("/_frizz/rpc/settingsGet")) return json({ result: {} })
  if (url.pathname.endsWith("/_frizz/rpc/dispatchPreferencesGet")) return json({ result: { backend: "claude", claude: { model: "opus", effort: "high" } } })
  if (url.pathname.endsWith("/_frizz/rpc/projectsList")) return json({ result: projects })
  if (url.pathname.endsWith("/_frizz/rpc/projectsRailCounts")) return json({ result: Object.fromEntries(projects.map((project) => [project.id, { queued: 0, running: 0 }])) })
  if (url.pathname.endsWith("/_frizz/rpc/githubStatus")) return json({ result: { inRepo: true, authed: true } })
  if (url.pathname.endsWith("/_frizz/rpc/codexModels") || url.pathname.endsWith("/_frizz/rpc/claudeModels") || url.pathname.endsWith("/_frizz/rpc/acpAgents")) return json({ result: [] })
  if (url.pathname.endsWith("/_frizz/rpc/mcpStatus")) return json({ result: { backend: "claude", servers: [] } })
  if (url.pathname.includes("/_frizz/")) return json({ result: null })
  return nativeFetch(input, init)
}

const { StatusRow } = await import("./components/StatusRow.tsx")
const { useConsoleDispatchTarget } = await import("./components/ConsoleProjectChip.tsx")
const { DispatchForm } = await import("./components/NewThreadModal.tsx")
const { TooltipProvider } = await import("./components/Tooltip.tsx")
const { ProjectSquare } = await import("./components/ProjectRail.tsx")
const { AllProjectsFolder } = await import("./components/MobileProjectRows.tsx")
const { pickConsoleDispatchProject } = await import("./lib/consoleDispatchProject.ts")
const { OPAQUE_SURFACE_BASE } = await import("./lib/overlaySurface.ts")
const { store } = await import("./store.ts")

const CURRENT = "frizz"
store.board = { projectName: "frizz", projectLabel: "colinhacks/frizz", githubRepo: "colinhacks/frizz", projectSlug: CURRENT, threads: [] } as never
pickConsoleDispatchProject(CURRENT)

// ─── The proposed menu ───────────────────────────────────────────────────────────────────────────────

type Variant = "check" | "rail"
type Where = "project" | "console"

/** The crumb's row today (ProjectCrumb.tsx ROW), with `hover:` standing in for Radix's `data-[highlighted]`. */
const ROW = "flex h-[26px] cursor-pointer items-center gap-2 rounded px-1.5 text-[12.5px] outline-none no-underline hover:bg-panel-2"
const SEPARATOR = "-mx-1.5 my-1.5 h-px bg-border"
/** The list ends on half a row, so the cut says it scrolls: 6px of padding, All projects and its rule (39px)
 *  on a project page, then the projects. */
const listMax = (where: Where) => 6 + (where === "project" ? 39 + 26 * 12.5 : 26 * 13.5)

function Menu({ variant, where }: { variant: Variant; where: Where }) {
  const ref = useRef<HTMLDivElement>(null)
  // Opened at the top, All projects first, and scrolled only when the checked project would be out of view;
  // then it sits in the middle.
  useLayoutEffect(() => {
    const band = ref.current
    const row = band?.querySelector<HTMLElement>("[data-current]")
    if (!band || !row || row.offsetTop + row.offsetHeight <= band.clientHeight - 6) return
    band.scrollTop = row.offsetTop - (band.clientHeight - row.offsetHeight) / 2
  }, [])
  const rail = variant === "rail"
  const allProjects = where === "project" && (
    <>
      <Row variant={variant} current={false} lead={<AllProjectsFolder projects={projects} counts={undefined} size={16} />} label="All projects" />
      <div className={rail ? "-ml-1.5 mr-0 my-1.5 h-px bg-border" : SEPARATOR} />
    </>
  )
  return (
    <div
      className={`${OPAQUE_SURFACE_BASE} flex flex-col overflow-hidden rounded-lg`}
      // One width on both pages, so the two read as one menu: the widest row today, the GitHub one, fits.
      style={{ width: rail ? 308 : 272 }}
    >
      <div className="relative min-h-0">
        {rail && (
          <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-9 border-l border-border bg-[color-mix(in_oklab,var(--color-inset)_35%,transparent)]" />
        )}
        <div ref={ref} data-scroll-view="one" className="relative scrollbar-none p-1.5 [overflow-y:auto]" style={{ maxHeight: listMax(where), paddingRight: rail ? 42 : undefined }}>
          {allProjects}
          {projects.map((p) => (
            <Row key={p.id} variant={variant} current={p.slug === CURRENT} lead={<ProjectSquare project={p} size={16} />} label={p.name} />
          ))}
        </div>
      </div>
      {where === "project" && (
        <div className="border-t border-border p-1.5">
          <a className={`${ROW} text-muted hover:text-fg`}>
            <span className="flex w-4 shrink-0 -translate-y-[0.2px] justify-center"><ArrowUpRight aria-hidden="true" size={14} /></span>
            <span className="min-w-0 flex-1 truncate">Open <span className="font-mono-keep">colinhacks/frizz</span> on GitHub</span>
          </a>
        </div>
      )}
    </div>
  )
}

function Row({ variant, current, lead, label }: { variant: Variant; current: boolean; lead: ReactNode; label: string }) {
  if (variant === "check") {
    return (
      <a data-current={current || undefined} className={`${ROW} text-fg`}>
        {lead}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <Check aria-hidden="true" size={13} className={current ? "shrink-0 text-fg/70" : "invisible shrink-0"} />
      </a>
    )
  }
  return (
    <div data-current={current || undefined} className="group/row flex items-center">
      <a className={`flex h-[26px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded pl-1.5 pr-2 text-[12.5px] text-fg hover:bg-panel-2 ${current ? "bg-panel-2 font-medium" : ""}`}>
        {lead}
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </a>
      <a
        title="Open in a new tab"
        className="relative -mr-[42px] ml-1.5 flex h-[26px] w-9 shrink-0 cursor-pointer items-center justify-center text-muted-70 before:absolute before:inset-x-[7px] before:inset-y-[3px] before:rounded before:content-[''] group-hover/row:text-muted hover:text-fg hover:before:bg-hover-strong"
      >
        <ArrowUpRight aria-hidden size={14} className="relative" />
      </a>
    </div>
  )
}

// ─── A frame: the real row and box, the menu open under the real trigger ─────────────────────────────

function ConsoleRowAndBox() {
  const { chip } = useConsoleDispatchTarget()
  return (
    <>
      <StatusRow onConsole railShown />
      <DispatchForm projectPicker={chip} pendingCard={false} />
    </>
  )
}

function Frame({ where, variant, caption }: { where: Where; variant: Variant; caption: string }) {
  const frame = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ top: number; left: number }>()
  useLayoutEffect(() => {
    let stop = false
    const place = () => {
      const root = frame.current
      const trigger = root?.querySelector<HTMLElement>(where === "project" ? "[data-project-crumb]" : "[data-console-project-chip]")
      if (!root || !trigger) return void (stop || requestAnimationFrame(place))
      // The trigger as it is drawn while its menu is open.
      trigger.setAttribute("data-state", "open")
      const r = trigger.getBoundingClientRect()
      const f = root.getBoundingClientRect()
      // Today's offsets: the crumb's menu 6px under it at its start; the chip's 5px under it, 11px left, so
      // the rows' squares stand under the chip's.
      setAt(where === "project" ? { top: r.bottom - f.top + 6, left: r.left - f.left } : { top: r.bottom - f.top + 5, left: r.left - f.left - 11 })
    }
    place()
    const again = setTimeout(place, 800)
    return () => {
      stop = true
      clearTimeout(again)
    }
  }, [where])
  return (
    <figure className="m-0 flex flex-col gap-3">
      <figcaption className="text-[12.5px] text-muted">{caption}</figcaption>
      <div ref={frame} className="relative overflow-hidden rounded-xl border border-border bg-bg p-6" style={{ width: 489 + 48, height: 560 }}>
        {where === "project" ? (
          <>
            <StatusRow railShown />
            <DispatchForm pendingCard={false} />
          </>
        ) : (
          <ConsoleRowAndBox />
        )}
        {at && (
          <div className="absolute" style={{ top: at.top, left: at.left }}>
            <Menu variant={variant} where={where} />
          </div>
        )}
      </div>
    </figure>
  )
}

function Before({ src, caption }: { src?: string; caption: string }) {
  if (!src) return null
  return (
    <figure className="m-0 flex flex-col gap-3">
      <figcaption className="text-[12.5px] text-muted">{caption}</figcaption>
      <div className="flex items-start justify-start overflow-hidden rounded-xl border border-border bg-bg p-6" style={{ width: 489 + 48, height: 560 }}>
        {/* Shot at 2x: the descriptor draws it at the size it stood on screen. */}
        <img srcSet={`${src} 2x`} alt="" />
      </div>
    </figure>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="m-0 text-[15px] font-semibold text-fg">{title}</h2>
      {children}
    </section>
  )
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const before = window.__MOCK_BEFORE ?? {}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <MemoryRouter>
      <TooltipProvider>
        <main className="flex min-h-screen flex-col gap-12 bg-panel p-10 text-fg">
          <h1 className="m-0 text-[18px] font-semibold">One project menu</h1>
          <Section title="Today">
            <div className="flex flex-wrap gap-8">
              <Before src={before.project} caption="Project page: All projects pinned above its own scroller" />
              <Before src={before.console} caption="All projects: a different menu, with a column of new-tab arrows" />
            </div>
          </Section>
          <Section title="A · The breadcrumb's menu on both (recommended)">
            <div className="flex flex-wrap gap-8">
              <Frame where="project" variant="check" caption="Project page: All projects is the first row and scrolls away with the list" />
              <Frame where="console" variant="check" caption="All projects: the same menu, picking where a new thread runs" />
            </div>
          </Section>
          <Section title="B · The Console's new-tab column on both">
            <div className="flex flex-wrap gap-8">
              <Frame where="project" variant="rail" caption="Project page" />
              <Frame where="console" variant="rail" caption="All projects" />
            </div>
          </Section>
        </main>
      </TooltipProvider>
    </MemoryRouter>
  </QueryClientProvider>,
)
