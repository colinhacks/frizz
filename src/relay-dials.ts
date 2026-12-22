/**
 * Which relay connections this process opened itself, and so whether "a newer connection replaced yours" is
 * news. A laptop wakes, the board gives its old socket up and dials another, and the relay then closes the old
 * one as replaced: until 2026-12-22 that late close was reported as a key that may have been copied.
 *
 * NOTHING HERE GOES BY TIME. A board that has just reconnected is also what a stolen key's replacement looks
 * like, and the relay's close can be heard ten seconds after it was sent (a WebSocket's `close` event waits for
 * the connection under it to end), so a late close or a recent redial excuses nothing. What does is the
 * relay naming the handshake that replaced the socket (RELAY_REPLACED_BY_PARAM in packages/shared/src/
 * relay-protocol.ts) and this process having been let in with that very handshake.
 */

/** `own`: this process, proven. `other`: not this process. `unsure`: it may have been, and nothing proves it. */
export type Replacer = "own" | "other" | "unsure";

/** One handshake this process dialed with, and what became of it. */
export class RelayDial {
  readonly owner: string;
  readonly issuedAt: number;
  private outcome: "dialing" | "opened" | "failed" = "dialing";
  private readonly waiting: Array<() => void> = [];

  constructor(owner: string, issuedAt: number) {
    this.owner = owner;
    this.issuedAt = issuedAt;
  }

  get state(): "dialing" | "opened" | "failed" {
    return this.outcome;
  }

  /** The relay let it in. */
  opened(): void {
    this.settle("opened");
  }

  /** Its socket ended. One that had opened stays opened: the relay let it in. */
  ended(): void {
    this.settle("failed");
  }

  /** Calls back once the dial has opened or failed. */
  whenSettled(tell: () => void): void {
    if (this.outcome === "dialing") this.waiting.push(tell);
    else tell();
  }

  private settle(outcome: "opened" | "failed"): void {
    if (this.outcome !== "dialing") return;
    this.outcome = outcome;
    for (const tell of this.waiting.splice(0)) tell();
  }
}

/** Far more than can still have a close on its way. A dial forgotten too soon reads as someone else's, never as ours. */
const REMEMBERED_DIALS = 256;

export class RelayDials {
  private readonly dials: RelayDial[] = [];

  /** `owner` is the name and key dialed for: an `issuedAt` is unique only among the handshakes of one. */
  begin(owner: string, issuedAt: number): RelayDial {
    const dial = new RelayDial(owner, issuedAt);
    this.dials.push(dial);
    if (this.dials.length > REMEMBERED_DIALS) this.dials.shift();
    return dial;
  }

  /**
   * Who took the place of `replaced`? `by` is the handshake the relay named, absent when it named none.
   * Calls back at once unless `by` is a dial of ours still in flight, which is then waited for: the old
   * socket's close and the new one's answer leave the relay together and can arrive in either order.
   */
  whoReplaced(replaced: RelayDial, by: number | undefined, tell: (who: Replacer) => void): void {
    const ours = this.dials.filter((dial) => dial.owner === replaced.owner);
    if (by !== undefined) {
      const named = ours.find((dial) => dial !== replaced && dial.issuedAt === by);
      if (!named) return tell("other");
      // Named, but never let in here: its answer was lost on the way, or someone else spent the handshake.
      return named.whenSettled(() => tell(named.state === "opened" ? "own" : "unsure"));
    }
    // A relay from before it named them. A dial of ours made since may be the one, and cannot be told from
    // another connection that came and went before it; with none, it was not this process.
    const since = ours.slice(ours.indexOf(replaced) + 1);
    tell(since.some((dial) => dial.state !== "failed") ? "unsure" : "other");
  }
}

/**
 * This process's own dials. One ledger for all of its connections, not one each: applying a remote setup in
 * the R menu stops one connection and starts another for the same name, which replaces the first.
 */
export const processDials = new RelayDials();
