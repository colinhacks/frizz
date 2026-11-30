// What Update & Restart would change on a source-checkout Frizz (`frizz-dev`), for the board's update
// control and the launcher's readout.
//
// The registry launcher can answer "is there a newer version, and which?" from npm. frizz-dev's update
// rebuilds an artifact from the checkout instead, and until this probe it answered nothing, which the
// board reads as "assume yes": the control stayed live forever, named no version, and every click
// rebuilt the same tree into the same digest and re-executed the launcher onto it. The artifact cache
// already keys on the source fingerprint, so the same fingerprint answers this question exactly: an
// update can change something only when the checkout's fingerprint differs from the running build's.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { FRIZZ_SOURCE_INPUTS, fingerprintSkipsPath, relevantSourceFingerprintAsync } from "./artifacts.ts";

const run = promisify(execFile);

/** How stale a reading may be before a status read starts a fresh one in the background. */
export const SOURCE_UPDATE_MAX_AGE_MS = 5_000;

/** The source identity a build was made from, as its manifest records it. */
export interface BuiltSource {
  revision: string;
  /** Absent on artifacts built before fingerprints; such a build is always worth replacing. */
  fingerprint?: string;
}

/** One reading of the checkout. `dirty` is whether the fingerprinted inputs differ from `revision`. */
export interface SourceObservation {
  revision: string;
  fingerprint: string;
  dirty: boolean;
}

/**
 * A build's name for people: the short commit, `-dirty` when it carried uncommitted edits (git
 * describe's own spelling). `dirty` undefined means unknown, which names the commit alone.
 */
export function sourceBuildLabel(revision: string, dirty?: boolean): string {
  const commit = /^[0-9a-f]{7,}$/.test(revision) ? revision.slice(0, 7) : revision;
  return dirty ? `${commit}-dirty` : commit;
}

async function gitOutput(sourceDir: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run("git", args, { cwd: sourceDir, encoding: "utf8" });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * Does `git status --porcelain -z --ignored=matching` report a change the fingerprint can see?
 *
 * The fingerprint does not read `.gitignore`: it walks every file in its closure except a fixed set
 * of build and state directories (artifacts.ts fingerprintSkipsPath). So an ignored file it reads, a
 * generated runtime or a local `.env`, moves the fingerprint, and plain `git status` would call that
 * tree clean: the board would then offer `4f75f7e → 4f75f7e`. So ignored entries are listed, and
 * every entry counts unless the fingerprint skips it too, which keeps `node_modules/` and `dist/` from
 * marking every tree dirty.
 */
export function statusTouchesFingerprint(porcelainZ: string): boolean {
  const entries = porcelainZ.split("\0");
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    // A rename or copy is followed by its source path as an entry of its own.
    if (code.includes("R") || code.includes("C")) index++;
    if (fingerprintSkipsPath(entry.slice(3))) continue;
    return true;
  }
  return false;
}

/** Read the checkout without blocking the event loop. */
export async function observeSource(sourceDir: string): Promise<SourceObservation> {
  const [head, status, fingerprint] = await Promise.all([
    gitOutput(sourceDir, ["rev-parse", "HEAD"]),
    gitOutput(sourceDir, ["status", "--porcelain", "-z", "--ignored=matching", "--", ...FRIZZ_SOURCE_INPUTS]),
    relevantSourceFingerprintAsync(sourceDir),
  ]);
  return { revision: head?.trim() || "unknown", fingerprint, dirty: status ? statusTouchesFingerprint(status) : false };
}

export interface SourceUpdateProbe {
  /** False only once a reading proves the checkout matches the running build. */
  updateAvailable(): boolean;
  /** The running build's label, for the board's version line. */
  version(): string | undefined;
  /** What an update would serve, while one is available. */
  updateVersion(): string | undefined;
  /** The label of any build, with its `-dirty` mark when this probe has seen its source. */
  label(source: BuiltSource): string;
  /** Take a fresh reading now (coalesced with one already running). */
  refresh(): Promise<void>;
}

export function createSourceUpdateProbe(options: {
  /** The build the control-plane child is serving now. */
  running: () => BuiltSource | undefined;
  observe: () => Promise<SourceObservation>;
  maxAgeMs?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}): SourceUpdateProbe {
  const maxAgeMs = options.maxAgeMs ?? SOURCE_UPDATE_MAX_AGE_MS;
  const now = options.now ?? Date.now;
  let latest: SourceObservation | undefined;
  let observedAt = -Infinity;
  let inFlight: Promise<void> | null = null;
  // A build's manifest records its commit and fingerprint but not whether the tree was clean. Every
  // reading that matches a fingerprint says so, and the running build is read within seconds of its
  // launch, so this names it correctly unless its source was edited before the first reading.
  const dirtyByFingerprint = new Map<string, boolean>();

  const refresh = (): Promise<void> => {
    inFlight ??= options
      .observe()
      .then((observation) => {
        latest = observation;
        dirtyByFingerprint.set(observation.fingerprint, observation.dirty);
      })
      .catch((error) => {
        // Forget the last answer rather than keep it: an edit or a checkout that raced this walk is
        // exactly when the checkout moved, and a stale "current" would refuse the click it needs.
        latest = undefined;
        options.onError?.(error);
      })
      .finally(() => {
        observedAt = now();
        inFlight = null;
      });
    return inFlight;
  };
  // Status reads are synchronous and frequent: answer from the last reading, and refresh behind it.
  const poke = () => {
    if (!inFlight && now() - observedAt >= maxAgeMs) void refresh();
  };
  const label = (source: BuiltSource) =>
    sourceBuildLabel(source.revision, source.fingerprint ? dirtyByFingerprint.get(source.fingerprint) : undefined);
  const updateAvailable = () => {
    poke();
    const running = options.running();
    // Unknown stays offered: a probe that cannot read the checkout must not take the update away.
    if (!latest || !running?.fingerprint) return true;
    return latest.fingerprint !== running.fingerprint;
  };

  void refresh();
  return {
    updateAvailable,
    version: () => {
      const running = options.running();
      return running ? label(running) : undefined;
    },
    updateVersion: () =>
      latest && updateAvailable() ? sourceBuildLabel(latest.revision, latest.dirty) : undefined,
    label,
    refresh,
  };
}
