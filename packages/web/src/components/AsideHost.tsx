// The Ask aside dialog's opener and host (2026-12-04). The dialog itself (AsideDialog.tsx) renders Markdown,
// so it lives in the thread-surfaces chunk and loads through lazySurfaces.tsx: the board's first paint
// carries only this, and nothing at all is drawn until an aside is opened.
import { useSnapshot } from "valtio"
import type { AsidePassage } from "@frizz/shared"
import { store } from "../store.ts"
import { useThreadSnapshot } from "../hooks.ts"
import { AsideDialog } from "./lazySurfaces.tsx"
import { ProjectScope } from "../lib/projectScope.tsx"
import { keyProject } from "../lib/threadKey.ts"

/** Where an aside was asked from: the whole thread, or a passage of one message. */
export interface AsideRequest {
  slug: string
  /** The passage, with where it is, for an aside started from a selection. */
  passage?: AsidePassage
}

/** Open Ask aside for a thread, or for a passage of it. */
export function openAside(request: AsideRequest): void {
  store.aside = request
}

/** The one Ask aside dialog, hosted by the page (PageHosts) like the Fork dialog. */
export function AsideHost() {
  const request = useSnapshot(store).aside as AsideRequest | null
  const thread = useThreadSnapshot(request?.slug)
  if (!request || !thread) return null
  const key = `${request.slug}:${request.passage?.sourceId ?? ""}:${request.passage?.start ?? ""}`
  // In the thread's project, which on the Console the page does not name: its drafts and pending comments
  // are keyed by that project's folder (lib/drafts.ts useProjectDir).
  return (
    <ProjectScope project={keyProject(request.slug)}>
      <AsideDialog key={key} thread={thread} passage={request.passage} onClose={() => { store.aside = null }} />
    </ProjectScope>
  )
}
