import { FRIZZ_ROUTE_PREFIX, RPC_CALL_HEADER, type ProjectCard } from "@frizz/shared"
import { isConsolePath, projectHref, projectSlug } from "../lib/base-path.ts"
import { spaNavigate } from "../lib/navigation.ts"
import { store } from "../store.ts"
import { parseRpcResponse } from "./rpc.ts"

// THIS PAGE'S PROJECT ADDRESS HAS STOPPED ANSWERING: find where the project went, by id, and go there.
//
// A rename in place is followed from the board itself (store.ts followRename): the server rebuilds the
// board under the new slug and pushes it down the open socket. Three things leave a page no such push to
// hear, and until 2026-11-30 each left it on an address that answers 404, with nothing on screen saying
// so and every send from it failing:
//
//   · a rename that also moves the folder, which closes the project and reopens it at the new path, so
//     every socket on the old address closes with it;
//   · a rename while this page had no socket (asleep, offline), whose delta went to nobody;
//   · a delete from another tab, window or phone.
//
// What the page does see in all three is its own feed failing: a socket that never opens, a board read
// refused. That is when it asks the registry where the project it holds lives now, by the id no rename
// changes. It asks at the unprefixed address, which is the launching project's and always answers,
// because its own no longer does. A project that is gone sends the page to the grid with the server's
// own `?unknown=` (index.ts unknownProjectPage), which is where a document load of the old address
// would have landed it.

let asking = false
const READ_TIMEOUT_MS = 10_000

/**
 * Ask where this page's project lives now, and follow it. `seen` hears the list it read, so the caller
 * can hand it to the rail's cache. Does nothing off a project's page, when the address still answers,
 * or when the list cannot be read (the server restarting): the next failure asks again.
 */
export async function followProjectAddress(seen?: (projects: ProjectCard[]) => void): Promise<void> {
  if (asking) return
  asking = true
  try {
    const here = projectSlug()
    if (!here || isConsolePath()) return
    // RPC_CALL_HEADER, as every read from the board carries (rpc.ts): a LAN board refuses a read without it.
    // Bounded, because one read that never answers (a half-open connection through the relay) would hold
    // `asking` for good, and with it every later check.
    const res = await fetch(`${FRIZZ_ROUTE_PREFIX}/rpc/projectsList`, {
      headers: { [RPC_CALL_HEADER]: "1" },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    const projects = (await parseRpcResponse(res, "projectsList")) as ProjectCard[]
    seen?.(projects)
    // The page moved on while the list was read: whatever it is on now asks for itself.
    if (projectSlug() !== here) return
    const held = store.board?.projectSlug === here ? store.board.projectId : undefined
    const project = held ? projects.find((p) => p.id === held) : projects.find((p) => p.slug === here)
    if (project?.slug === here) return
    if (project) {
      const rest = location.pathname.slice(projectHref(here).length)
      spaNavigate(`${projectHref(project.slug)}${rest}${location.search}${location.hash}`, { replace: true })
    } else {
      spaNavigate(`/?unknown=${encodeURIComponent(here)}`, { replace: true })
    }
  } catch {
    // No list, nothing learned.
  } finally {
    asking = false
  }
}
