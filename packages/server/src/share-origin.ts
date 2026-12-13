import { PUBLIC_ORIGIN_MESSAGE } from "./share-route.ts"

// WHERE A NEW SHARE LINK POINTS: the public address the launcher in front of this server serves the board
// at, as the launcher last said. It says so at this server's ready and at every change (dev-supervisor.ts
// tellPublicOrigin), and dev-child.ts records it here. The launcher is the only one that knows: a saved
// name it could not bring up (taken, or its tunnel failed to start) stays in `cloud.json` with nothing
// serving it, and a link minted on it would open nothing.

let origin: string | null | undefined

/** The address, null when the launcher serves none, undefined until it has said anything. */
export function launcherPublicOrigin(): string | null | undefined {
  return origin
}

/** Record what the launcher said. Undefined forgets it, for tests. */
export function setLauncherPublicOrigin(next: string | null | undefined): void {
  origin = next
}

/** Record a PUBLIC_ORIGIN_MESSAGE from the launcher; anything else is not this module's. */
export function receiveLauncherMessage(message: unknown): void {
  const sent = message as { type?: unknown; origin?: unknown } | null
  if (sent?.type === PUBLIC_ORIGIN_MESSAGE) origin = typeof sent.origin === "string" ? sent.origin : null
}
