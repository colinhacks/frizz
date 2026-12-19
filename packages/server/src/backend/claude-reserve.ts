import { setTimeout as delay } from "node:timers/promises"

// A daemon can outlive several servers. Ask the attached server (which shares one
// account helper across every project), never run a helper in a worker's cwd.
// A missed reply must neither strand an unblocked worker nor unlock a known hold.
export function createClaudeReserve(
  send: (requestId: number) => boolean,
  changed: (held: boolean) => void,
) {
  let held = false
  let waiting = 0
  let sequence = 0
  let pending: { id: number; result: Promise<boolean>; finish: (state: unknown) => void } | undefined

  function check(): Promise<boolean> {
    if (pending) return pending.result
    const id = ++sequence
    let resolve!: (held: boolean) => void
    const promise = new Promise<boolean>((done) => { resolve = done })
    const timer = setTimeout(() => finish("unknown"), 30_000)
    timer.unref()
    function finish(state: unknown) {
      if (pending?.id !== id) return
      clearTimeout(timer)
      pending = undefined
      if (state === "held" || state === "clear") held = state === "held"
      resolve(held)
    }
    pending = { id, result: promise, finish }
    if (!send(id)) finish("unknown")
    return promise
  }

  // The query can end while the server is still asking the helper. Detach
  // just this hook rather than cancelling a check shared with another agent.
  function stillHeld(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false)
    return new Promise((resolve) => {
      const abort = () => resolve(false)
      signal.addEventListener("abort", abort, { once: true })
      check().then((value) => {
        signal.removeEventListener("abort", abort)
        resolve(value)
      })
    })
  }

  return {
    check,
    waiting: () => waiting > 0,
    answer(id: unknown, state: unknown) {
      if (pending && pending.id === id) pending.finish(state)
    },
    async wait(signal: AbortSignal) {
      if (!await stillHeld(signal) || signal.aborted) return
      if (++waiting === 1) changed(true)
      try {
        // The helper caches for a minute; another worker may already have
        // refreshed the list or completed a handover in the meantime.
        do {
          await delay(10_000, undefined, { signal }).catch(() => {})
        } while (await stillHeld(signal))
      } finally {
        if (--waiting === 0) changed(false)
      }
    },
  }
}
