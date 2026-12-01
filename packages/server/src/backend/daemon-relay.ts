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
// What this cannot save: bytes already handed to the kernel for a runtime that dies without reading
// them. Only an acknowledged stream would, and no daemon here speaks one.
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
  /** Deliver a line to the attached runtime, or queue it for the next one. */
  send(line: string): "delivered" | "queued" | "dropped"
  /** Deliver a line to the attached runtime, or discard it: for what the daemon sends afresh on attach
   *  anyway (an open permission request), or what only matters live (stderr, a diagnostic). */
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

export function createRelay(options: RelayOptions): Relay {
  let client: Socket | null = null
  let queue: string[] = []
  let queuedBytes = 0
  let dropped = 0

  const write = (line: string): boolean => {
    if (!client?.writable) return false
    try { client.write(`${line}\n`); return true } catch { return false }
  }
  const release = (): void => {
    client = null
    options.onDetach?.()
  }

  return {
    attached: () => client,
    send(line) {
      if (write(line)) return "delivered"
      const bytes = Buffer.byteLength(line) + 1
      if (options.evict === "newest" ? queue.length >= options.maxLines || queuedBytes + bytes > options.maxBytes : bytes > options.maxBytes) {
        dropped++
        return "dropped"
      }
      queue.push(line)
      queuedBytes += bytes
      while (queue.length > options.maxLines || queuedBytes > options.maxBytes) {
        queuedBytes -= Buffer.byteLength(queue.shift()!) + 1
        dropped++
      }
      return "queued"
    },
    sendIfAttached: write,
    dropped: () => dropped,
    attach(sock, before, after) {
      client = sock
      const flushed = queue
      queue = []
      queuedBytes = 0
      dropped = 0
      try {
        for (const line of before) sock.write(`${line}\n`)
        for (const line of flushed) sock.write(`${line}\n`)
        for (const line of after?.(flushed) ?? []) sock.write(`${line}\n`)
      } catch {}
      const letGo = (): void => { if (client === sock) release() }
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
