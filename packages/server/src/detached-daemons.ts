// A DETACHED DAEMON is a module frizz spawns as its own `node <file>` process. Unlike every other
// module in this workspace it must therefore EXIST AS A REAL FILE at runtime — being reachable
// through an `import` is not enough.
//
// That is the trap this module exists to close. A promoted frizz artifact is ONE esbuild bundle
// (`<artifact>/runtime/src/index.js`), so a daemon referenced the obvious way —
// `new URL("./thing-daemon.ts", import.meta.url)` — resolves to a sibling path the bundle never
// emitted. `spawn()` still succeeds; node then exits MODULE_NOT_FOUND, and the caller reports the
// generic "daemon exited before it became ready". Nothing in dev catches it, because in a source
// checkout the `.ts` really is on disk.
//
// Live incident 2026-07-23: the Codex app-server moved into a detached daemon at 10:34, the artifact
// was promoted at 12:16, and every Codex dispatch, follow-up, steer and interrupt failed until this
// was found. Three layers now make that unrepeatable:
//   1. artifacts.ts bundles every entry below beside index.js,
//   2. artifacts.ts then ASSERTS each one landed — a build that would ship a missing daemon fails,
//   3. resolveDetachedDaemonEntry() checks the file exists and names what it looked for if not.
//
// An update builds this source inside the PREVIOUS launcher, so artifacts.ts imports this module out of
// the source it is building instead of using the list compiled into itself. Keep it to node builtins.
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

/** Every module spawned as its own node process, as a path relative to the `ui` workspace root. */
export const DETACHED_DAEMON_ENTRIES = [
  "packages/server/src/backend/codex-app-server-daemon.ts",
  // The agent host: the one process that runs every thread's Claude session broker and ACP relay and
  // serves each on a socket, so an agent and its running turn survive a frizz restart. Started by
  // agent-host.ts for the first thread that needs it.
  "packages/server/src/backend/agent-host-daemon.ts",
  // The transcript search indexer, while Settings.transcriptSearch is on (transcript-search.ts). Spawned
  // ATTACHED, unlike the two above: it serves the running server and ends when that server does. It
  // is here because it is still its own `node <file>` process, so it must ship as a real sibling .js.
  "packages/server/src/transcript-search-daemon.ts",
  // Its reader, which that daemon starts for each batch of changed transcripts and which exits once the
  // batch is read (transcript-search-reader.ts says why it is a process of its own).
  "packages/server/src/transcript-search-reader.ts",
  // Deliberately SHORT beyond these. One thing is pointedly absent:
  //
  //   dev-bootstrap.ts — see the exemption in dev-supervisor.ts. Emitting it woke a control-plane
  //     path that had been dead in artifacts since artifacts existed, and that path is not safe to
  //     run there yet.
  //
  // Add an entry only when something is genuinely spawned as its own process IN PRODUCTION.
] as const

/** The arguments that start a daemon there is one of per project, `[process.execPath, ...detachedDaemonArgv(entry)]`.
 *
 * It relays lines and otherwise waits, so V8's default young generation is mostly room it never needs: a
 * daemon at rest is 52 MB with it and 46 MB with a 1 MB semi-space (Node 26.13, 2026-12-22). It has to be on the
 * command line, because V8 has sized the heap by the time a script could ask (`v8.setFlagsFromString` changed
 * nothing). The agent host is not started with it: there is one, and it carries every thread's traffic. */
export function detachedDaemonArgv(entry: string): string[] {
  return ["--max-semi-space-size=1", entry]
}

/** The filename an entry must be emitted under, beside the runtime bundle. */
export function detachedDaemonOutputName(entry: string): string {
  return (entry.split("/").pop() ?? entry).replace(/\.ts$/, ".js")
}

/**
 * Resolve a spawnable daemon file next to the CALLER's module: the bundled `.js` in a promoted
 * artifact, the `.ts` in a source checkout. Pass the caller's own `import.meta.url` — in the bundle
 * every module reports the bundle's URL, which is exactly where the daemons are emitted.
 *
 * Throws naming both candidates rather than handing `spawn()` a path that does not exist, so the
 * failure reads as a packaging bug instead of a mysterious dead daemon.
 */
export function resolveDetachedDaemonEntry(moduleUrl: string, basename: string): string {
  const candidates = [`./${basename}.js`, `./${basename}.ts`].map((rel) => fileURLToPath(new URL(rel, moduleUrl)))
  const found = candidates.find((path) => existsSync(path))
  if (!found) throw new Error(`frizz is missing the ${basename} entry — looked for ${candidates.join(" and ")}`)
  return found
}
