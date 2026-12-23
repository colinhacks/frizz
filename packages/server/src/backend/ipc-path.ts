// One local IPC endpoint address, spelled the way the running platform can actually bind it.
//
// Frizz's detached daemons — the Claude session broker, the codex app-server daemon, the codex native
// listener — each talk to the server over a local socket whose path is DERIVED from the identity they
// serve (state dir + session/project id), so a restarted frizz can find a daemon it did not spawn
// without a registry. That derivation is what this module owns.
//
// POSIX gets a filesystem unix socket under the OS temp dir. The name is hashed short because unix
// socket paths cap at ~104 bytes on macOS/BSD and a project state dir alone is easily longer.
//
// WINDOWS HAS NO AF_UNIX FILESYSTEM SOCKETS. `net.Server.listen()` on a `.sock` path under %TEMP%
// fails with `listen EACCES: permission denied` — measured on Windows Server 2022 / node 26.7.0,
// which is what made every broker-backed session unreachable there: the daemon died on
// `socket-listen-failed` before it could publish its record, and every dispatch timed out with "did
// not become ready". Named pipes live in their own kernel namespace, node's `net` module binds and
// connects them natively, and they have no length limit — so win32 gets `\\.\pipe\<name>` built from
// the same hashed identity, and the POSIX spelling is unchanged byte for byte.
//
// Three consequences of the pipe namespace that callers depend on, all measured on the same box:
//
//   - `existsSync()` is TRUE for a bound pipe and FALSE once its listener closes, so the liveness
//     gates that ask "is the socket still there" keep working unmodified.
//   - `unlinkSync()` throws EINVAL. A pipe is reclaimed by the kernel when its last handle closes, so
//     there is nothing to unlink and nothing to leak; every unlink on this path is already either
//     `try {} catch {}` or gated on win32.
//   - A pipe leaves NO FILE BEHIND, which is why stale-socket-sweep.ts correctly does nothing on
//     win32 — there is no corpse to collect.
import { chmodSync, lstatSync, mkdirSync, statSync } from "node:fs"
import { dirname, join } from "node:path"

/**
 * Address a local IPC endpoint by NAME — `frizz-claude-<key>`, `frizz-codex-<key>`, … — and get back
 * the platform's spelling of it: `$TMPDIR/<name>.sock` on POSIX, `\\.\pipe\<name>` on Windows.
 *
 * `name` must already be short and collision-resistant (hash the identity into it), because the POSIX
 * spelling inherits the ~104-byte unix socket path limit.
 */
export function frizzIpcPath(name: string): string {
  if (process.platform === "win32") return `\\\\.\\pipe\\${name}`
  return join(process.env.TMPDIR ?? "/tmp", `${name}.sock`)
}

/**
 * The same, for an endpoint this server SENDS A THREAD'S ENVIRONMENT TO, its keys included: at an address where no
 * other person on the machine can be listening first. $TMPDIR is a person's own on macOS. On most Linux machines it
 * is /tmp, where anybody can bind any name, so there the socket goes in a directory only its owner can open. A
 * running daemon is found by the address its record names, never by this one, so it can move between two builds.
 */
export function privateIpcPath(name: string): string {
  const path = frizzIpcPath(name)
  if (process.platform === "win32") return path
  const uid = process.getuid!(), parent = statSync(dirname(path))
  if (parent.uid === uid && (parent.mode & 0o022) === 0) return path
  const dir = join(dirname(path), `frizz-${uid}`)
  try { mkdirSync(dir, { mode: 0o700 }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
  const own = lstatSync(dir)
  if (!own.isDirectory() || own.uid !== uid) throw new Error(`${dir} belongs to someone else, so Frizz cannot start its agents there. Set TMPDIR to a folder of your own and start Frizz again.`)
  if ((own.mode & 0o077) !== 0) chmodSync(dir, 0o700)
  return join(dir, `${name}.sock`)
}
