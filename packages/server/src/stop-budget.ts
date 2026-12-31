import { randomBytes } from "node:crypto"

/**
 * How long a stop may take, in the one place both ends of it read. The supervisor spends this budget, and
 * `frizz stop` waits for it from another terminal: while each kept its own number, the command gave up at
 * 10s on a board that was allowed 25, and said it "did not stop" while it was stopping.
 */

// A server's public shutdown deadline is diagnostic, not proof that its ownership fence is safe to
// abandon. Leave enough room for the child to finish that late drain before escalating to a signal.
export const CHILD_STOP_TIMEOUT_MS = 15_000
// POSIX only: how long a child that ignored the IPC ask gets to answer SIGTERM before SIGKILL. A
// child whose event loop is wedged answers neither, so this is the bound on a wedged child's life,
// not a second drain budget (its own force timer already fired at CHILD_STOP_TIMEOUT_MS).
export const CHILD_KILL_GRACE_MS = 5_000

/**
 * The drain's own bound: the child's whole stop budget (the ask, then SIGTERM, then SIGKILL) plus
 * room for the proxy to close. A drain still running past this has wedged somewhere no per-step
 * bound covers, and the operator gets the terminal back without having to find the second Ctrl-C.
 */
export const SUPERVISOR_DRAIN_DEADLINE_MS = CHILD_STOP_TIMEOUT_MS + CHILD_KILL_GRACE_MS + 5_000

/** How long a launcher that is done waits for its thread pool before it leaves without it. */
const EXIT_WAIT_MS = 1_000

/** How long `frizz stop` waits: the supervisor's whole bound, and a moment for it to release its record. */
export const STOP_WAIT_MS = SUPERVISOR_DRAIN_DEADLINE_MS + 2_000

/**
 * End this process now, whatever libuv's pool is doing. Only for a process whose work is already drained
 * and whose parent does not read its exit code.
 *
 * `process.exit` joins the pool's threads, and a DNS lookup holds one until the system resolver gives up.
 * On a machine that lost its network there is usually one in flight, so a server that had finished its
 * shutdown sat in that join, past JavaScript and deaf to SIGTERM, until the supervisor killed it.
 */
export function exitNow(code: number): void {
  process.exitCode = code
  // An exit handler that throws must not leave the process running past its drain.
  try {
    process.emit("exit", code)
  } finally {
    process.kill(process.pid, "SIGKILL")
  }
}

/**
 * `process.exit` for a launcher, which ends within a second or so whatever its thread pool is doing, and
 * with its own exit code: a login service reads that code to tell a stop from a crash.
 *
 * It is a plain exit once nothing holds the pool. Otherwise the process is replaced by a shell that exits
 * with the code, because `execve` ends the threads instead of joining them. Where there is no `execve`
 * (Windows, Node before 22.15 and 23.11) only the kill is left, and the code is lost.
 */
export function exitWithCode(code: number): void {
  let answered = false
  randomBytes(1, () => { answered = true })
  const deadline = Date.now() + EXIT_WAIT_MS
  setInterval(() => {
    // One thread held is enough to hold the exit, and the byte above is then answered by another.
    if (answered && !process.getActiveResourcesInfo().some((kind) => /^(?:FSReq|GetAddrInfo)/u.test(kind))) process.exit(code)
    if (Date.now() < deadline) return
    try {
      process.emit("exit", code)
    } finally {
      // Node 24 on Windows exports execve and throws when it is called, so the platform decides.
      if (process.platform !== "win32" && typeof process.execve === "function") process.execve("/bin/sh", ["/bin/sh", "-c", `exit ${code}`], {})
      process.kill(process.pid, "SIGKILL")
    }
  }, 20)
}
