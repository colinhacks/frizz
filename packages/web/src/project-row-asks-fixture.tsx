import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router"
import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { MobileProjectRows } from "./components/MobileProjectRows.tsx"
import { setThemePreference } from "./lib/theme.ts"
import "./styles.css"

// Browser QA for the PHONE PROJECT LIST'S ASK BADGE (MobileProjectRows RowAsks): the real list, at a phone's
// width, with one, two and three-digit counts, a row with none, and the current project's check beside a badge.
//
//   /project-row-asks-fixture.html               — the dark theme
//   /project-row-asks-fixture.html?theme=light   — the light theme
//   /project-row-asks-fixture.html?current=nub   — the check on a row with no badge (any slug, or "@console")

const params = new URLSearchParams(location.search)
setThemePreference(params.get("theme") === "light" ? "light" : "dark")

const project = (slug: string, name: string): ProjectCard =>
  ({ id: slug, slug, name, path: `/Users/me/code/${slug}`, lastOpenedAt: "2026-11-30T00:00:00.000Z", stale: false, iconStatus: "none" }) as ProjectCard

const projects = [
  project("frizz", "frizz"),
  project("zod", "zod"),
  project("nub", "nub"),
  project("hey-api", "openapi-ts"),
  project("pullfrog", "pullfrog"),
]
const counts: Record<string, ProjectRailCounts> = {
  frizz: { queued: 2, running: 1, asks: 2 },
  zod: { queued: 1, running: 0, asks: 1 },
  nub: { queued: 0, running: 3, asks: 0 },
  "hey-api": { queued: 12, running: 0, asks: 12 },
  pullfrog: { queued: 104, running: 0, asks: 104 },
} as Record<string, ProjectRailCounts>

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter>
      <div className="min-h-screen bg-bg text-fg">
        <MobileProjectRows projects={projects} home="/Users/me" counts={counts} current={params.get("current") ?? "zod"} onPickCurrent={() => {}} />
      </div>
    </MemoryRouter>
  </QueryClientProvider>,
)
