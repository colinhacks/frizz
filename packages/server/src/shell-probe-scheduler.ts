// ONE SHELL PROBE FOR THE WHOLE SERVER, AT MOST ONCE PER WINDOW.
//
// The background-shell liveness probe (tailer.ts, probeShellVerdicts) costs the same whatever it is
// asked about: `lsof` walks every process on the machine, about half a second of kernel time on a Mac
// running ~1,200 processes. It was batched, but only per tailer and per tick, and every shell's
// re-probe falls due on its own schedule (a tenth of its age, see shellProbeTtlMs). So two shells
// almost never fell due in the same tick, and the batch was one file nearly every time: on 2026-12-02
// the maintainer's server ran 12 `lsof`s in 15 seconds, each about one shell, about 0.4 of a core —
// four times the rate the TTL comment above it had measured, because the rate grew with the number of
// live shells across every thread in every project.
//
// So the asking is pooled here, across every tailer the server runs. A tailer registers once and calls
// `request()` when it has a shell due; the scheduler starts at most one probe per `minIntervalMs`, and
// when it does it takes every due shell from every tailer into that one run. Shells falling due at
// staggered moments wait for the next window instead of each starting its own, so the number of runs
// is bounded by the clock, never by how many threads or shells there are. The first request after a
// quiet window runs at once (a zero timer, so one synchronous board assembly has queued everything it
// wants first); a death is noticed at most one window later than before.
//
// Verdicts go back to the tailer that asked, which keeps its own cache: a DEAD verdict is terminal per
// tailer, so a shared cache would let one tailer decide another's shells (see shellAliveCache).

/** What a probe is asked about, by output file. Structural, so this module does not import the tailer. */
export interface ProbedShell {
  outputFile: string
}

export interface ShellProbeClient<S extends ProbedShell, V> {
  /** Every shell this client wants asked in the run that is starting. What it returns is its own to
   *  forget: the client clears its queue here. */
  take(): S[]
  /** The run's answers for what `take()` handed over. A probe that threw answers with an empty map. */
  settle(batch: readonly S[], verdicts: ReadonlyMap<string, V>): void
}

export interface ShellProbeScheduler<S extends ProbedShell, V> {
  /** Add a client; returns the function that removes it. */
  register(client: ShellProbeClient<S, V>): () => void
  /** A client has a shell due. Runs now if the window allows, otherwise once it does. */
  request(): void
}

/** About 10s between runs: a dead shell is noticed within one window of its due time, and the server
 *  runs at most six probes a minute however many shells it watches. */
export const SHELL_PROBE_WINDOW_MS = 10_000

export function createShellProbeScheduler<S extends ProbedShell, V>(opts: {
  probe: (shells: readonly S[]) => Promise<ReadonlyMap<string, V>>
  minIntervalMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => { unref?: () => unknown }
}): ShellProbeScheduler<S, V> {
  const minIntervalMs = opts.minIntervalMs ?? SHELL_PROBE_WINDOW_MS
  const now = opts.now ?? Date.now
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clients = new Set<ShellProbeClient<S, V>>()
  let lastStart: number | undefined
  let armed = false
  let inFlight = false
  let again = false

  function request(): void {
    if (armed) return
    if (inFlight) {
      again = true
      return
    }
    armed = true
    const wait = lastStart === undefined ? 0 : Math.max(0, lastStart + minIntervalMs - now())
    setTimer(run, wait).unref?.()
  }

  function run(): void {
    armed = false
    const batches: Array<[ShellProbeClient<S, V>, S[]]> = []
    for (const client of clients) {
      const batch = client.take()
      if (batch.length > 0) batches.push([client, batch])
    }
    if (batches.length === 0) return
    // One file asked once, whichever tailers want it.
    const unique = new Map<string, S>()
    for (const [, batch] of batches) for (const shell of batch) if (!unique.has(shell.outputFile)) unique.set(shell.outputFile, shell)
    lastStart = now()
    inFlight = true
    // Through a promise even if the probe throws synchronously, or `inFlight` would never clear.
    void Promise.resolve()
      .then(() => opts.probe([...unique.values()]))
      .catch(() => new Map<string, V>())
      .then((verdicts) => {
        for (const [client, batch] of batches) {
          try {
            client.settle(batch, verdicts)
          } catch {
            // one client failing to file its answers is no reason to lose the others'
          }
        }
      })
      .finally(() => {
        inFlight = false
        if (again) {
          again = false
          request()
        }
      })
  }

  return {
    register(client) {
      clients.add(client)
      return () => clients.delete(client)
    },
    request,
  }
}
