import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

// WHERE FRIZZ'S MACHINE-GLOBAL STATE LIVES.
//
// `~/.frizz` is not idiomatic anywhere: Linux has had the XDG base directories for a decade, Windows
// has LocalAppData, macOS has Application Support. But an existing install cannot be relocated — this
// tree reaches gigabytes (measured: 1.8 GB of promoted artifacts and 1.5 GB of browser profiles
// against 28 MB of actual thread state), agents hold live file descriptors into it, and the threads
// have no backup anywhere else. So: DETECT first, and only choose for a machine that has never run
// Frizz.
//
//   1. `~/.frizz` exists  -> use it for everything, unchanged, forever. Nobody migrates.
//   2. otherwise         -> the platform's idiomatic locations, XDG variables honored individually.
//
// The three roots exist because the content genuinely differs in kind, which is the whole point of
// the XDG split: `cache` is regenerable and safe to delete (artifacts, browser profiles, quota
// snapshots — the gigabytes), `data` is the threads and cannot be recovered, `state` is logs, locks
// and launch bookkeeping. On a legacy install all three collapse to `~/.frizz` and every historical
// path stays byte-identical.
//
// There is deliberately NO `runtime` root, and the reason is worth stating because XDG says there
// should be one.
//
// `$XDG_RUNTIME_DIR` (`/run/user/<uid>`, mode 0700, wiped at logout) is exactly right for locks and
// sockets. But it exists only on Linux, and only when a session manager set it. macOS has no
// equivalent, so a portable rule has to fall back to `$TMPDIR` — and that is where the platforms
// stop agreeing:
//
//   · macOS  `$TMPDIR` is `/var/folders/…/T`, PRIVATE to one user (drwx------).
//   · Linux  `$TMPDIR` is normally unset, so it means `/tmp`: world-writable, SHARED by every account.
//
// One rule, two security properties. Frizz's launch lock and port reservations are machine-global
// mutexes, and putting them in a shared `/tmp` breaks them in a way that does not self-heal, because
// of how staleness is decided: `pidIsAlive` (project-identity.ts) probes `process.kill(pid, 0)` and
// treats EPERM as ALIVE — correct within one account, where EPERM means "running, just not signalable
// by me". Across accounts EPERM is also what you get for someone else's process, so another user's
// abandoned lock reads as permanently held. Nobody can reclaim it, and every launch on that machine
// blocks on a PID it has no business waiting for. A 0700 `/tmp/frizz` from whoever got there first
// fails even earlier, with EACCES.
//
// So locks live in `state`, which is under the user's own home (or their `$XDG_STATE_HOME`) and is
// therefore per-user by construction — the one property the runtime dir was wanted for. The only
// thing given up is the OS wiping them at reboot, which Frizz does not need: it already ages locks out
// itself, by PID plus process-start generation.
//
// Sockets, the other thing a runtime root would serve, already solve this for themselves.
// `claude-broker-host.ts` hashes them into `$TMPDIR` as `frizz-claude-<16 hex of sha256(stateDir,
// sessionId)>.sock` — unique per state directory, so two accounts cannot collide even in a shared
// `/tmp`, and short, which is mandatory: a unix socket path cannot exceed ~104 bytes on macOS, and a
// nested XDG path plus a session UUID would blow straight through that.

export interface FrizzPaths {
  /** Threads, attachments, project identity. Losing this loses the product. */
  data: string
  /** Logs and launch bookkeeping — persistent, reconstructible, not precious. */
  state: string
  /** Promoted artifacts, staged plugins, browser profiles, quota snapshots. Safe to delete. */
  cache: string
  /** True when an existing `~/.frizz` was found and every root collapsed onto it. */
  legacy: boolean
}

export interface FrizzPathOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  home?: string
  /** Injected so the whole resolution matrix is testable without touching a filesystem. */
  exists?: (path: string) => boolean
}

export const LEGACY_DIR_NAME = ".frizz"

export function legacyFrizzRoot(home = homedir()): string {
  return join(home, LEGACY_DIR_NAME)
}

/** An XDG variable counts only when it is SET and ABSOLUTE; the spec says to ignore relative values. */
function xdg(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]
  return value && (value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value)) ? value : undefined
}

/**
 * Is `child` at or below `parent`? Windows-only question, compared with both separators and without
 * case, because the caller may be a POSIX host simulating win32 — where `path.join` normalizes
 * nothing and `C:\Users\x` and `c:/users/x` are the same directory to Windows itself.
 */
function insideHome(child: string, home: string): boolean {
  const norm = (value: string) => value.replace(/[\\/]+$/u, "").replaceAll("\\", "/").toLowerCase()
  const parent = norm(home)
  const inner = norm(child)
  return inner === parent || inner.startsWith(`${parent}/`)
}

function windowsRoots(env: NodeJS.ProcessEnv, home: string): Omit<FrizzPaths, "legacy"> {
  // Never Roaming: a multi-gigabyte artifact cache must not follow a user between machines, which is
  // exactly what %APPDATA% would do to it.
  //
  // %LOCALAPPDATA% DESCRIBES THE PROCESS'S OWN HOME, so it is authoritative only when it actually
  // sits under the home being resolved. Trusting it unconditionally made `frizzPaths({ home })` —
  // the one mechanism every sandbox has (`projectStateDir(id, home)`, `registryPath(home)`,
  // `machineConfigPath(home)`, `serverAddressPath(home)`) — collapse onto the live machine's single
  // `%LOCALAPPDATA%\Frizz` tree on win32, whatever home it was handed: a test run wrote the real
  // account's `settings.json` and registry (caught by the first Windows suite run, 2026-08-24). It is
  // the same leak that let a test retire `~/.frizz/server.lock` under a live server on 2026-08-08,
  // and darwin/xdg never had it because they derive every root from `home` already.
  //
  // The test is CONTAINMENT rather than "was home passed explicitly", because production reads these
  // paths both ways — `frizzRoots()` with no home and `registryPath(home = homedir())` with one — and
  // a rule that answered differently for the two would split one machine's state across two trees.
  // %USERPROFILE% is gone from the fallback for the same reason and costs nothing: `homedir()` already
  // returns it on win32, so `home` IS %USERPROFILE% unless a caller deliberately named another root.
  const local = env.LOCALAPPDATA && insideHome(env.LOCALAPPDATA, home)
    ? env.LOCALAPPDATA
    : join(home, "AppData", "Local")
  const base = join(local, "Frizz")
  return {
    data: join(base, "Data"),
    state: join(base, "State"),
    cache: join(base, "Cache"),
  }
}

function darwinRoots(home: string): Omit<FrizzPaths, "legacy"> {
  const support = join(home, "Library", "Application Support", "Frizz")
  return {
    data: support,
    // macOS has no state directory concept; Application Support is where this belongs, and the log
    // files themselves already live under each project's own directory.
    state: support,
    cache: join(home, "Library", "Caches", "Frizz"),
  }
}

function xdgRoots(env: NodeJS.ProcessEnv, home: string): Omit<FrizzPaths, "legacy"> {
  return {
    data: join(xdg(env, "XDG_DATA_HOME") ?? join(home, ".local", "share"), "frizz"),
    state: join(xdg(env, "XDG_STATE_HOME") ?? join(home, ".local", "state"), "frizz"),
    cache: join(xdg(env, "XDG_CACHE_HOME") ?? join(home, ".cache"), "frizz"),
  }
}

/**
 * Resolve Frizz's global roots.
 *
 * An explicitly SET XDG variable wins on every platform, including macOS and Windows — a developer
 * who has configured XDG has asked for it and should get it. Everything else follows the platform.
 */
export function frizzPaths(options: FrizzPathOptions = {}): FrizzPaths {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const home = options.home ?? homedir()
  const exists = options.exists ?? existsSync

  const legacyRoot = legacyFrizzRoot(home)
  if (exists(legacyRoot)) {
    return { data: legacyRoot, state: legacyRoot, cache: legacyRoot, legacy: true }
  }

  const explicit = {
    data: xdg(env, "XDG_DATA_HOME"),
    state: xdg(env, "XDG_STATE_HOME"),
    cache: xdg(env, "XDG_CACHE_HOME"),
  }
  const platformRoots = platform === "win32"
    ? windowsRoots(env, home)
    : platform === "darwin"
      ? darwinRoots(home)
      : xdgRoots(env, home)

  return {
    data: explicit.data ? join(explicit.data, "frizz") : platformRoots.data,
    state: explicit.state ? join(explicit.state, "frizz") : platformRoots.state,
    cache: explicit.cache ? join(explicit.cache, "frizz") : platformRoots.cache,
    legacy: false,
  }
}

/**
 * The roots, resolved once per process.
 *
 * Deliberately cached: resolution stats the legacy directory, and a launch asks for these paths from
 * dozens of call sites. More importantly it must not CHANGE mid-process — a run that resolved
 * `~/.frizz` at boot and something else later would split one project's state across two trees.
 */
let cached: FrizzPaths | undefined
export function frizzRoots(): FrizzPaths {
  return (cached ??= frizzPaths())
}

/** Test-only: drop the memo so a case can resolve under a different HOME or platform. */
export function resetFrizzRoots(): void {
  cached = undefined
}

/**
 * A temp directory no other install or OS user can collide inside.
 *
 * `$TMPDIR` is per-user on macOS (`/var/folders/…`, drwx------) but on Linux it is normally unset,
 * so it means a world-shared `/tmp`. A bare `/tmp/frizz-<name>` is therefore shared between two OS
 * accounts AND between two installs of one account: the first creator sets the mode, and the second
 * writer gets EACCES or silently prunes the first one's files.
 *
 * Keying the DIRECTORY on a path that lives under $HOME is the fix already used for the broker
 * sockets (claude-broker-host.ts). Pass a state dir for per-PROJECT isolation, or leave the default
 * for per-install — which is enough wherever the filenames are already content- or id-addressed and
 * only a sweep is destructive.
 */
export function frizzTempDir(name: string, key?: string): string {
  const digest = createHash("sha256").update(key ?? frizzRoots().data).digest("hex").slice(0, 16)
  return join(tmpdir(), `${name}-${digest}`)
}

/** `<data>/projects/<id>` — a project's own directory, and the value of `stateDir` everywhere. */
export function projectStateDir(projectId: string, home?: string): string {
  return join(home ? frizzPaths({ home }).data : frizzRoots().data, "projects", projectId)
}

/**
 * `<data>/host` — the folder the server is launched on when the command is typed outside a project.
 *
 * A server serves a board, so it needs a project to start with, and a launch from a folder that is
 * not one has none. The launcher stands this folder in (launcher.ts hostWorkspace). It is a project in every way but one: it is never in
 * the registry, so the dashboard does not list it.
 */
export function launchHostDir(home?: string): string {
  return join(home ? frizzPaths({ home }).data : frizzRoots().data, "host")
}

/**
 * True for a file under `<data>/projects/<id>/attachments/` — something the human dropped onto a
 * prompt. The composer already shows those inline in the human's own bubble, so a worker's `Read` (or
 * Codex `view_image`) of one is the one image read whose picture the transcript should NOT repeat
 * (maintainer 2026-08-27). Any other image the worker reads — a screenshot it took, a file it
 * found on disk — still renders as its card. `home` is for tests; production resolves the memoized
 * roots.
 */
export function isPromptAttachmentPath(path: string, home?: string): boolean {
  const data = home ? frizzPaths({ home }).data : frizzRoots().data
  const rel = relative(join(data, "projects"), resolve(path))
  if (!rel || isAbsolute(rel)) return false
  const parts = rel.split(sep)
  return parts.length >= 3 && parts[0] !== ".." && parts[1] === "attachments"
}

/**
 * `<data>/server.lock` — WHERE THE MACHINE'S FRIZZ IS, at one fixed path.
 *
 * One frizz per machine, so its address belongs somewhere that does not depend on which project
 * happened to launch it. The per-project lock is a record of a LAUNCH (pid, owner tokens, the lease);
 * this is a record of an ADDRESS, and the difference matters to anything long-lived that has to find
 * the server again later.
 *
 * A worker's frizz MCP server is exactly that: a detached daemon outlives restart after restart, and
 * an address it was handed once at spawn is frozen while the port behind it is not. Reading THIS file
 * per call is what lets a live worker survive an "Update & Restart" instead of needing one of its own.
 * `<data>` is the same root `projectStateDir` uses, so it is always `../..` from any state dir — which
 * is how the dependency-free shim finds it without knowing this module's platform rules.
 */
export function serverAddressPath(home?: string): string {
  return join(home ? frizzPaths({ home }).data : frizzRoots().data, "server.lock")
}

/**
 * The machine address for the frizz root a given project state dir lives under — `../..` from it.
 *
 * ALWAYS PREFER THIS over the `homedir()` default above. The default reads real machine state, and a
 * server booted inside a test or a sandbox stack would publish (and then, on its clean exit, RETIRE)
 * the address of the maintainer's actual running frizz. That is not hypothetical: it happened on
 * 2026-08-08, when a `startup-transaction.test.ts` run silently deleted `~/.frizz/server.lock` out
 * from under a live server on port 50020, and it looked exactly like a rogue second instance.
 *
 * Deriving it from the state dir instead makes the path follow whatever sandbox the caller is already
 * in, with no new option to thread and nothing to remember. It is also the SAME derivation the worker
 * shim uses (`dirname(dirname(FRIZZ_STATE_DIR))`, cc-worker/bin/frizz-mcp.mjs), so the two cannot
 * disagree about where the address lives.
 */
export function serverAddressPathForStateDir(stateDir: string): string {
  return join(dirname(dirname(stateDir)), "server.lock")
}
