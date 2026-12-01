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

/**
 * One reading of the checkout. `dirty` is whether git sees uncommitted changes under the fingerprinted
 * inputs. The fingerprint also reads files git ignores, so a tree can move with `dirty` still false.
 */
export interface SourceObservation {
  revision: string;
  fingerprint: string;
  dirty: boolean;
  /** A fingerprinted input has an unresolved merge conflict. Present only when true. */
  conflicted?: true;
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

/** The porcelain codes git gives a path with an unresolved merge conflict (git-status(1), "Short Format"). */
const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/**
 * Does the same `git status` output list a conflicted path the fingerprint reads? A merge, rebase,
 * cherry-pick or stash pop that stopped on a conflict leaves its markers in the tree, which no build
 * can typecheck, and the tree is back where it was once the merge is resolved or aborted. So while one
 * is unresolved there is nothing to install: an agent's half-done merge in the checkout offered an
 * update that was gone by the tap (colinhacks/frizz#154, 2026-12-01).
 */
export function statusHasConflicts(porcelainZ: string): boolean {
  const entries = porcelainZ.split("\0");
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    if (code.includes("R") || code.includes("C")) index++;
    if (UNMERGED.has(code) && !fingerprintSkipsPath(entry.slice(3))) return true;
  }
  return false;
}

/** Read the checkout without blocking the event loop. */
export async function observeSource(sourceDir: string): Promise<SourceObservation> {
  const [head, status, fingerprint] = await Promise.all([
    gitOutput(sourceDir, ["rev-parse", "HEAD"]),
    // --no-optional-locks: a plain `git status` refreshes the index under `.git/index.lock`, and this
    // runs every few seconds in a checkout where other processes commit, so it would make their git
    // commands fail on the lock it holds.
    gitOutput(sourceDir, ["--no-optional-locks", "status", "--porcelain", "-z", "--ignored=matching", "--", ...FRIZZ_SOURCE_INPUTS]),
    relevantSourceFingerprintAsync(sourceDir),
  ]);
  return {
    revision: head?.trim() || "unknown",
    fingerprint,
    dirty: status ? statusTouchesFingerprint(status) : false,
    ...(status && statusHasConflicts(status) ? { conflicted: true as const } : {}),
  };
}

export interface SourceUpdateProbe {
  /** False only once a reading proves the checkout matches the running build. */
  updateAvailable(): boolean;
  /** The running build's label, for the board's version line. */
  version(): string | undefined;
  /** What an update would serve, while one is available. Never the same string as `version()`. */
  updateVersion(): string | undefined;
  /** The label of any build, with its `-dirty` mark when this probe has seen its source. */
  label(source: BuiltSource): string;
  /**
   * Take a reading that starts after this call. One already running is waited out first, since it
   * may have started before the edit that prompted the call.
   */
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
  let lastError: string | undefined;
  // A build's manifest records its commit and fingerprint but not whether the tree was clean. Every
  // reading of that same commit and fingerprint says so, and the running build is read within seconds
  // of its launch, so this names it correctly unless its source was edited before the first reading.
  // Keyed on both: committing the edits a dirty build was made from keeps its fingerprint, and the
  // clean reading of the new commit must not rename the running build as its old commit, clean.
  const dirtyBySource = new Map<string, boolean>();
  const sourceKey = (revision: string, fingerprint: string) => `${revision}\0${fingerprint}`;

  const read = (): Promise<void> => {
    inFlight ??= options
      .observe()
      .then((observation) => {
        latest = observation;
        lastError = undefined;
        dirtyBySource.set(sourceKey(observation.revision, observation.fingerprint), observation.dirty);
      })
      .catch((error) => {
        // Unknown again, rather than the answer before it: an edit or a checkout racing the walk is the
        // usual failure, and exactly when the checkout moved, so a stale "current" would refuse the click.
        latest = undefined;
        // Once per distinct failure, not on every status read while it lasts.
        const message = error instanceof Error ? error.message : String(error);
        if (message !== lastError) options.onError?.(error);
        lastError = message;
      })
      .finally(() => {
        observedAt = now();
        inFlight = null;
      });
    return inFlight;
  };
  const refresh = async (): Promise<void> => {
    if (inFlight) await inFlight;
    await read();
  };
  // Status reads are synchronous and frequent: answer from the last reading, and refresh behind it.
  const poke = () => {
    if (!inFlight && now() - observedAt >= maxAgeMs) void read();
  };
  const label = (source: BuiltSource) =>
    sourceBuildLabel(
      source.revision,
      source.fingerprint ? dirtyBySource.get(sourceKey(source.revision, source.fingerprint)) : undefined
    );
  const updateAvailable = () => {
    poke();
    // Before the "unknown stays offered" rule below: a conflicted checkout cannot be built, whatever
    // build it is compared with.
    if (latest?.conflicted) return false;
    const running = options.running();
    // Unknown stays offered: a probe that cannot read the checkout must not take the update away.
    if (!latest || !running?.fingerprint) return true;
    return latest.fingerprint !== running.fingerprint;
  };
  // The board draws `version → updateVersion`, so the two may never read the same while an update is
  // offered. A commit label repeats across different trees: two rounds of uncommitted edits on one
  // commit, which in a checkout other agents edit all day is the usual case, or a build whose own tree
  // was never read. The fingerprints are what differ, so each side is named by its commit and its tree,
  // cut just past the first character where the two differ. `-dirty` gives way to the tree there: the
  // phone's Settings row has room for about 30 characters beside its label.
  const versions = (): { version?: string; updateVersion?: string } => {
    const available = updateAvailable();
    const running = options.running();
    const version = running ? label(running) : undefined;
    if (!latest || !available) return { version };
    const updateVersion = sourceBuildLabel(latest.revision, latest.dirty);
    if (updateVersion !== version) return { version, updateVersion };
    const ours = running?.fingerprint;
    let length = 4;
    while (ours && length < latest.fingerprint.length && ours.slice(0, length) === latest.fingerprint.slice(0, length)) length++;
    return {
      // A build from before fingerprints has no tree to show, and the checkout's alone tells them apart.
      version: running && ours ? `${sourceBuildLabel(running.revision)}+${ours.slice(0, length)}` : version,
      updateVersion: `${sourceBuildLabel(latest.revision)}+${latest.fingerprint.slice(0, length)}`,
    };
  };

  void read();
  return {
    updateAvailable,
    version: () => versions().version,
    updateVersion: () => versions().updateVersion,
    label,
    refresh,
  };
}
