import { randomBytes } from "node:crypto";

/**
 * A launcher whose libuv thread pool stops answering looks alive: its event loop turns, it proxies every
 * request, and it logs nothing. But signing, async file reads and DNS lookups run on that pool, so each
 * one waits forever. It happened to a board on 2026-12-31, on Node 24.4.1: all 14 pool threads were idle,
 * the relay handshake was never signed, and the phone lost the board until the launcher was replaced. Why
 * the threads stopped waking is not known.
 *
 * Nothing inside the process restarts the pool, and `process.exit()` waits for its threads too, so a frozen
 * launcher cannot even stop. `process.execve` does neither: it replaces the process, threads included, and
 * keeps the pid, the terminal and the launch lease.
 */

const PROBE_EVERY_MS = 5_000;
/** Ticks a probe may miss. Each one is a turn of a live event loop, so sleep and a blocked loop count for nothing. */
const FROZEN_AFTER_TICKS = 3;
const MIN_UPTIME_MS = 60_000;
/** After a reload that did not cure it: a pool held by a dead network disk must not reload the board every minute. */
const MIN_UPTIME_AFTER_RELOAD_MS = 10 * 60_000;
const EXIT_PROBE_MS = 1_000;

/** The smallest job the pool runs. Exported for the test that freezes a real pool. */
export const askThreadPool = (answered: () => void): void => {
  randomBytes(1, answered);
};

const RELOADED = "FRIZZ_THREAD_POOL_RELOAD";

/** Added to the environment of the launcher a frozen one is replaced with. */
export const threadPoolReloadEnv = { [RELOADED]: "1" } as const;

/** Whether this launcher replaced a frozen one. Removed as it is read, so no child or later reload inherits it. */
export function takeThreadPoolReload(env: NodeJS.ProcessEnv = process.env): boolean {
  const reloaded = env[RELOADED] === "1";
  delete env[RELOADED];
  return reloaded;
}

/** Node 24 on Windows exports `execve` and throws when it is called, so the platform decides. */
export const canReplaceProcess = process.platform !== "win32" && typeof process.execve === "function";

export interface ThreadPoolWatchOptions {
  /** Replace this launcher in place. Never returns when it works; false when it cannot right now, and it is asked again. */
  reload?: (reason: string) => Promise<boolean>;
  warn: (message: string) => void;
  /** This launcher already replaced a frozen one: see takeThreadPoolReload. */
  reloaded: boolean;
  everyMs?: number;
  uptimeMs?: () => number;
  probe?: (answered: () => void) => void;
}

/** Watch this process's thread pool, and reload the launcher when the pool stops answering. */
export function watchThreadPool(options: ThreadPoolWatchOptions): { stop(): void } {
  const everyMs = options.everyMs ?? PROBE_EVERY_MS;
  const uptimeMs = options.uptimeMs ?? (() => process.uptime() * 1000);
  const probe = options.probe ?? askThreadPool;
  const startedAt = uptimeMs();
  let asked = false;
  let missed = 0;
  let warned = false;
  let reloading = false;

  const tick = () => {
    if (!asked) {
      asked = true;
      missed = 0;
      probe(() => {
        asked = false;
        if (warned) options.warn("the launcher's thread pool is answering again");
        warned = false;
      });
      return;
    }
    if (++missed < FROZEN_AFTER_TICKS || reloading) return;
    const reason = `the launcher's thread pool has not answered for ${Math.round((missed * everyMs) / 1000)}s`;
    const wait = (options.reloaded ? MIN_UPTIME_AFTER_RELOAD_MS : MIN_UPTIME_MS) - (uptimeMs() - startedAt);
    if (!options.reload || wait > 0) {
      if (warned) return;
      warned = true;
      const next = options.reload ? `reloading in ${Math.ceil(wait / 1000)}s unless it recovers` : "stop Frizz and start it again";
      options.warn(`${reason}, so nothing that needs it can finish; ${next}`);
      return;
    }
    reloading = true;
    void options.reload(reason).catch(() => false).then(() => { reloading = false; });
  };

  const timer = setInterval(tick, everyMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

/**
 * `process.exit`, for a launcher whose thread pool may be frozen. With a pool that answers, it is
 * `process.exit`. With one that does not, the process becomes a shell that exits with the same code, so
 * the service that started Frizz still reads a clean stop as one.
 */
export function exitLauncher(code: number, probe: (answered: () => void) => void = askThreadPool): void {
  probe(() => process.exit(code));
  setTimeout(() => {
    process.emit("exit", code);
    if (canReplaceProcess) process.execve!("/bin/sh", ["/bin/sh", "-c", `exit ${code}`], {});
    process.kill(process.pid, "SIGKILL");
  }, EXIT_PROBE_MS);
}
