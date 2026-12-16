import { SUPERVISOR_STATUS_PATH, type RemoteLink } from "@frizz/server/restart-supervisor";

/**
 * What a launch says about reaching the board from a phone when it joined a Frizz already running.
 *
 * L and R belong to the terminal that started the board, and one the login service started has no terminal
 * at all. A joined launch used to leave the phone out: no address, and nothing to say when the board's
 * connection was down. So it asks the board, and names the commands that work from any terminal.
 */
export interface ReopenedRemote {
  /** `https://<hostname>/`, when the board is served beyond this machine. */
  address?: string;
  /** The connection is down, for how long, and what to check. */
  warning?: string;
  /** The line under the block. */
  hint: string;
}

const STATUS_TIMEOUT_MS = 1_500;
/** A connection down for less than this is most likely reconnecting. */
const OFFLINE_WORTH_SAYING_MS = 60_000;

export async function readRemoteLink(port: number, fetcher: typeof fetch = fetch): Promise<RemoteLink | undefined> {
  try {
    const origin = `http://127.0.0.1:${port}`;
    const response = await fetcher(`${origin}${SUPERVISOR_STATUS_PATH}`, {
      headers: { origin, "cache-control": "no-store" },
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const { remote } = (await response.json()) as { remote?: Partial<RemoteLink> };
    if (typeof remote?.hostname !== "string" || !remote.hostname) return undefined;
    return {
      hostname: remote.hostname,
      ...(typeof remote.connected === "boolean" ? { connected: remote.connected } : {}),
      ...(typeof remote.since === "number" ? { since: remote.since } : {}),
      ...(remote.gaveUp === true ? { gaveUp: true } : {}),
    };
  } catch {
    // A board from before this field, or one mid-restart: the launch says what it can without it.
    return undefined;
  }
}

/** The same, for a board that was just restarted: it answers a moment before it has set up its saved address. */
export async function awaitRemoteLink(port: number, options: { fetcher?: typeof fetch; attempts?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<RemoteLink | undefined> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let left = options.attempts ?? 20; ; left--) {
    const link = await readRemoteLink(port, options.fetcher);
    if ((link && (link.gaveUp || link.connected !== false)) || left <= 1) return link;
    await sleep(500);
  }
}

/** `restarted` names what runs a board this command just restarted, in place of one it found running. */
export function describeReopened(remote: RemoteLink | undefined, command: string, options: { restarted?: string; now?: number } = {}): ReopenedRemote {
  const now = options.now ?? Date.now();
  const lead = options.restarted ? `restarted from the login service (${options.restarted})` : "reopened the Frizz already running";
  if (!remote) return { hint: `${lead} · to reach it from a phone, run ${command} restart --foreground and press R · ${command} stop ends it` };
  // The address is another key's now: no Public line and no sign-in link for it, only how to get one back.
  if (remote.gaveUp)
    return {
      warning: `A phone cannot reach this board: the Frizz relay says ${remote.hostname} now belongs to another key, so Frizz stopped reconnecting. Run ${command} restart --foreground and press R to set up an address again.`,
      hint: `${lead} · ${command} stop ends it`,
    };
  const down = remote.connected === false && remote.since !== undefined ? now - remote.since : 0;
  return {
    address: `https://${remote.hostname}/`,
    ...(down >= OFFLINE_WORTH_SAYING_MS
      ? { warning: `A phone cannot reach this board: its connection to ${remote.hostname} has been down for ${downFor(down)}. Frizz keeps retrying, so check this machine's internet connection or VPN.` }
      : {}),
    hint: `${lead} · ${command} link signs in a phone · restart --foreground takes it over here · stop ends it`,
  };
}

/** `4m`, `17h 37m`, `2d 3h`. */
function downFor(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const pair = (high: number, unit: string, low: number, lower: string) => `${high}${unit}${low ? ` ${low}${lower}` : ""}`;
  if (hours >= 24) return pair(Math.floor(hours / 24), "d", hours % 24, "h");
  return hours ? pair(hours, "h", minutes % 60, "m") : `${minutes}m`;
}
