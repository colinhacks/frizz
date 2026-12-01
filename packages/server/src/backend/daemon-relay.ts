// WHAT A DETACHED DAEMON OWES THE RUNTIME ATTACHED TO IT, AND THE NEXT ONE — shared by all three daemon
// families (the Claude session broker, the codex app-server daemon, the ACP agent daemon). Each relays
// its child's output to whichever Frizz runtime holds its socket, and queues it while none does, so a
// turn outlives a restart. Each kept its own copy of that until 2026-11-30 (the ACP one copied from the
// codex one), and only the ACP copy had learned, in colinhacks/frizz#123, to let go of a runtime at its FIN.
//
// With node's default `allowHalfOpen: false`, a socket that reads its peer's FIN ends its own side a tick
// later, and a write after that throws nothing: it fails with EPIPE a tick later still and DESTROYS the
// socket, discarding every line buffered behind a slow reader. A daemon that let go only at `close`, and
// wrote to any socket it still held, wrote into that window, and those lines were neither delivered nor
// queued: 9,289 to 12,806 of 15,000 gone from an ACP transcript across restarts (colinhacks/frizz#123),
// and a few per detach from the codex and Claude daemons, whose runtimes destroy their sockets rather
// than half-close. Two rules close it, and either alone lost no line in daemon-relay.test.ts's half-close
// test with the other taken out (2026-11-30): a line is written only to a `writable` socket, which a socket
// stops being the moment node ends it, and a runtime is let go at the FIRST of `end`, `close` and
// `error`, which is also when the daemon learns it is unattached and starts its idle clock.
//
// A THIRD RULE BOUNDS WHAT A RUNTIME THAT STOPS READING CAN TAKE WITH IT: a line goes into the socket only
// while the socket's buffer has room (`write()` said so, or `drain` has fired since), and waits in the
// queue otherwise. Every copy before this one wrote each line straight in, so a runtime that fell behind
// had the rest of the agent's output buffered in the daemon for it, and a runtime that then gave up (the
// ACP bridge drains for 1s on shutdown, then destroys its socket) took all of it: 4,664 to 9,246 of 15,000
// lines in a restart under load (2026-11-30, the Mac at a load average of 985). Now it can take at most a
// socket buffer's worth (about 64KB, plus the kernel's), and what waited in the queue goes to the next
// runtime. While a runtime is attached the queue is not capped, as the socket's buffer never was; the caps
// apply once it detaches, when a reattach is what the queue is for.
//
// What this cannot save: what the socket already held for a runtime that stops reading. Only a runtime
// saying what it received would, and no daemon here hears that. Re-queueing the lines whose write failed
// was tried, and duplicated lines the runtime had read: node joins buffered writes into one `writev` and
// fails them together (broker-detach-loss, 2026-11-30).
import type { Socket } from "node:net"

export interface RelayOptions {
  maxLines: number
  maxBytes: number
  /** Which line goes when the queue is full. `newest`: the one being queued, so the next hello can say
   *  the stream has a hole where it was (codex, ACP). `oldest`: a reattaching runtime would rather have
   *  the recent story whole than the whole story cut short (Claude). Both count it in `dropped()`. */
  evict: "newest" | "oldest"
  /** The attached runtime let go, or was let go, and nothing is attached now. */
  onDetach?: () => void
}

export interface Relay {
  /** The attached runtime's socket, or null while none is attached. */
  attached(): Socket | null
  /** Deliver a line to the attached runtime, or queue it: for the attached runtime once its socket has
   *  room, and for the next one if it detaches first. */
  send(line: string): "delivered" | "queued" | "dropped"
  /** Deliver a line to the attached runtime and to no other: for what the daemon sends afresh on attach
   *  anyway (an open permission request), or what only matters live (stderr, a diagnostic). Queued
   *  behind what the runtime is still owed, in order, and discarded if it detaches first. False when
   *  nothing is attached. */
  sendIfAttached(line: string): boolean
  /** Lines given up since the last attach. Read it for the hello BEFORE `attach`, which resets it. */
  dropped(): number
  /** Take `sock` as the attached runtime and hand it `before`, the queue, then `after(queue)`, in that
   *  order and ahead of any live line. A runtime still attached is replaced, not closed: whether to
   *  close it is the daemon's call. */
  attach(sock: Socket, before: readonly string[], after?: (flushed: readonly string[]) => readonly string[]): void
  /** Let go of the attached runtime without closing it, counting `lost` lines it will never see (a
   *  frame too long to relay). Returns it, for the daemon to close. */
  detach(lost?: number): Socket | null
}

interface Queued {
  line: string
  /** Only for the runtime attached when it was sent (`sendIfAttached`). */
  live: boolean
}

export function createRelay(options: RelayOptions): Relay {
  let client: Socket | null = null
  let queue: Queued[] = []
  let queuedBytes = 0
  let dropped = 0

  const size = (line: string): number => Buffer.byteLength(line) + 1
  /** Hand a line to the attached socket if it has room. False leaves the line with the caller. */
  const write = (line: string): boolean => {
    if (!client?.writable || client.writableNeedDrain) return false
    try { client.write(`${line}\n`); return true } catch { return false }
  }
  /** Move queued lines into the socket, in order, for as long as it has room. */
  const pump = (): void => {
    while (queue.length && write(queue[0].line)) queuedBytes -= size(queue.shift()!.line)
  }
  const enqueue = (line: string, live: boolean): void => {
    queue.push({ line, live })
    queuedBytes += size(line)
  }
  const overCap = (): boolean => queue.length > options.maxLines || queuedBytes > options.maxBytes
  /** Hold the queue to its caps, giving up lines the way this daemon chose. */
  const trim = (): void => {
    while (overCap()) {
      queuedBytes -= size((options.evict === "newest" ? queue.pop() : queue.shift())!.line)
      dropped++
    }
  }
  /** What the attached runtime was the only one owed goes with it. */
  const forgetLive = (): void => {
    if (!queue.some((entry) => entry.live)) return
    queue = queue.filter((entry) => !entry.live)
    queuedBytes = queue.reduce((bytes, entry) => bytes + size(entry.line), 0)
  }
  const release = (): void => {
    client = null
    forgetLive()
    trim()
    options.onDetach?.()
  }

  return {
    attached: () => client,
    send(line) {
      if (!queue.length && write(line)) return "delivered"
      if (client) {
        enqueue(line, false)
        return "queued"
      }
      const bytes = size(line)
      if (options.evict === "newest" ? queue.length >= options.maxLines || queuedBytes + bytes > options.maxBytes : bytes > options.maxBytes) {
        dropped++
        return "dropped"
      }
      enqueue(line, false)
      trim()
      return "queued"
    },
    sendIfAttached(line) {
      if (!client?.writable) return false
      if (!queue.length && write(line)) return true
      enqueue(line, true)
      return true
    },
    dropped: () => dropped,
    attach(sock, before, after) {
      client = sock
      forgetLive()
      const flushed = queue.map((entry) => entry.line)
      dropped = 0
      try { for (const line of before) sock.write(`${line}\n`) } catch {}
      for (const line of after?.(flushed) ?? []) enqueue(line, false)
      pump()
      const letGo = (): void => { if (client === sock) release() }
      sock.on("drain", () => { if (client === sock) pump() })
      sock.on("end", letGo)
      sock.on("close", letGo)
      sock.on("error", letGo)
    },
    detach(lost = 0) {
      dropped += lost
      const sock = client
      if (sock) release()
      return sock
    },
  }
}
