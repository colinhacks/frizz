// A MODULE LOADED ON FIRST USE, WHOSE FAILED LOAD IS NOT KEPT.
//
// The obvious cache, `held ??= import("x")`, keeps a rejected promise as faithfully as a resolved one:
// one failed chunk request and every later caller is handed that failure until the page reloads. The
// app's chunks reach a phone through the relay, where a request can fail and the next one succeed.
//
// So a load that fails is tried once more after a pause, for the callers already waiting, and if that
// fails too the failure is handed to them and forgotten: the next caller starts a new load.
//
// What a second `import()` of the same module does is the browser's, and they differ. Measured
// 2026-11-10 with a module whose first request is answered 503 and every later one 200:
//
//     Chrome 150      never asks again; the second and third import() fail with no request made
//     WebKit 27.2     asks again, and the second import() succeeds
//     Firefox 157     asks again, and the second import() succeeds
//
// A phone is WebKit or Chrome on Android. In Chrome nothing short of a reload brings the module back,
// and this file does not pretend otherwise: the retry there fails at once, with the same error.
//
// A load can also fail because the module is GONE: the page runs a build the server no longer serves
// (lib/staleBundle.ts), and no retry of any browser brings it back. So before a failure is handed to
// its callers, the page asks whether it is a build behind, and if it is reloads, and the callers wait
// on the reload rather than drawing an error it is about to replace.

import { reloadIfStaleBundle } from "./staleBundle.ts"

export type LazyModuleOptions = {
  /** The pause before the one retry. */
  retryAfterMs?: number
  /** The pause itself; a test passes its own. */
  wait?: (ms: number) => Promise<void>
  /** Whether a reload is under way that makes the failure moot (lib/staleBundle.ts); a test passes its own. */
  reloading?: () => Promise<boolean>
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** `load` run on the first call and its result kept; a load that fails twice is forgotten. */
export function lazyModule<T>(
  load: () => Promise<T>,
  { retryAfterMs = 800, wait = pause, reloading = () => reloadIfStaleBundle("a module failed to load") }: LazyModuleOptions = {},
): () => Promise<T> {
  let held: Promise<T> | undefined
  return () => {
    held ??= load()
      .catch(() => wait(retryAfterMs).then(load))
      .catch(async (error: unknown) => {
        held = undefined
        // The page is about to be replaced: never settle, so the caller keeps its placeholder until then.
        if (await reloading()) return new Promise<T>(() => {})
        throw error
      })
    return held
  }
}
