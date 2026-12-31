#!/usr/bin/env node
import { bindHostIsExposed } from "@frizz/server/local-origin";
import { liveSessions, loadSessionState, remoteDevicesLine, sessionEpochLogLine, sessionEpochNotice } from "@frizz/server/access-codes";
import { claudeRetentionWarning, claudeTranscriptRetention, claudeUserSettingsFile } from "@frizz/server/claude-retention";
import { qrAreaOf, renderQrLines } from "@frizz/server/qr";
import { listSessions, signOutSession } from "./sessions-cli.ts";
import { SUPERVISOR_ACCESS_CODE_PATH } from "@frizz/server/restart-supervisor";
import { createAccessPane, NO_LINK_NOTICE, type AccessPane } from "./access-pane.ts";
import { installPaneHost, type PaneHost } from "./pane-host.ts";
import { createRemoteController, type RemoteController } from "./remote-controller.ts";
import { awaitRemoteLink, describeReopened, readRemoteLink } from "./reopened.ts";
import { readCloudConfig } from "./cloud.ts";
import { remoteReachedLine } from "./remote-pane.ts";
import { createRemoteMenu } from "./remote-menu.ts";
import { LOOPBACK_BIND_HOST } from "@frizz/server/local-origin";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { launchApp, launchBrowserTab } from "./browser.ts";
import { Readout, noticeOnlyReadout, renderSupervisorActivity, tildePath } from "./readout.ts";
import {
  appendCrashRecord,
  attachTerminalMirror,
  createLogger,
  logEnvironment,
  runLogPath,
  setAmbientLogger,
  type Logger,
} from "@frizz/server/logging";
import {
  buildFrizzArtifact,
  assertArtifactHostCompatible,
  defaultArtifactRoot,
  ensureStableFrizzArtifact,
  promoteCurrentSourceArtifact,
  promoteFrizzArtifact,
  readFrizzArtifact,
  readStableArtifact,
  type ArtifactBuildStep,
  type FrizzArtifact,
} from "./artifacts.ts";
import { createSourceUpdateProbe, observeSource, type SourceUpdateProbe } from "./source-update.ts";
import { canReplaceProcess, exitLauncher, takeThreadPoolReload, threadPoolReloadEnv, watchThreadPool } from "./thread-pool.ts";
import type { UpdatePrepareProgress } from "@frizz/server/dev-supervisor";
import { assertLaunchPrerequisites, assertRequiredExecutables } from "./preflight.ts";
import { DEFAULT_DEV_PORT, fallbackPort } from "@frizz/shared";
import {
  acquireGlobalLaunchLock,
  allocatePort,
  boardAddress,
  canBindPort,
  resolveLaunchIntent,
  expectedOwnerHealth,
  FIRST_ARTIFACT_LAUNCH_LOCK_TIMEOUT_MS,
  helpText,
  isHostWorkspace,
  liveMachineServer,
  liveMachineServerPort,
  liveWorkspaceOwner,
  readFrizzHealth,
  durableReexecArgs,
  adoptSandbox,
  cleanupSandbox,
  askMachineChecks,
  parseCliArgs,
  prepareSandbox,
  persistLauncher,
  probeFrizz,
  JOIN_PROBE_TIMEOUT_MS,
  prepareBeforeGlobalLaunchLock,
  readPreferredPort,
  STOP_SLOW_MESSAGE,
  stopProjectLaunch,
  resolveLaunchControlTarget,
  type LaunchControlTarget,
  type StopProjectLaunchResult,
  restartDirectory,
  restartPort,
  resolveWorkspace,
  sourceLabel,
  sourceWorkspaceDir,
  supervisorNeedsAttention,
  waitForWorkspace,
  workspaceFromLaunchTarget,
  workspaceLaunchTarget,
  type CliOptions,
  type Workspace,
} from "./launcher.ts";
import {
  adoptProjectLaunchOwner,
  projectLaunchEnvironment,
  projectLaunchOwnerTokenFromEnvironment,
  projectLaunchTargetFromEnvironment,
  processGenerationIsStale,
  readProjectLaunchOwner,
  tryAcquireProjectLaunchOwner,
  verifyProjectLaunchDelegate,
  type ProjectLaunchLease,
  type ProjectLaunchTarget,
} from "@frizz/server/project-launch";
import { frizzPaths } from "@frizz/server/frizz-paths";
import { findById, registerProject } from "@frizz/server/project-registry";
import { ProjectServedElsewhereError, servingRecordElsewhere } from "@frizz/server/project-serving";
import { releaseOwnPortReservation, resolveProjectLabel } from "@frizz/server/project-identity";
import { farewell, restartFrizz, stopLogLine } from "./restart.ts";
import type { RestartRunner } from "@frizz/server/stop-request";
import { runServiceCommand, sourceServiceLaunches, sourceServiceProgram } from "./service.ts";

/** The checklist frizz-dev's update button draws while the build runs, in the order it draws it. */
const UPDATE_BUILD_STEPS: ReadonlyArray<{ key: ArtifactBuildStep; label: string }> = [
  { key: "capture", label: "Copying the source" },
  { key: "typecheck", label: "Type-checking" },
  { key: "web", label: "Building the web UI" },
  { key: "runtime", label: "Building the server" },
  { key: "finalize", label: "Finishing the build" },
];

function fail(error: unknown): never {
  console.error(`frizz: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

/** The version this checkout reports, for the readout header. Best-effort; never fails a launch. */
function sourceVersion(): string | undefined {
  try {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")
    ) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

const argv = process.argv.slice(2);
const sourceCommand = process.env.FRIZZ_SOURCE_COMMAND ?? "frizz-dev";
/**
 * build/promote are ARTIFACT verbs: they suppress the readout and the foreground hold, do one
 * job and exit. Launching is not one of them — there is exactly one way to start Frizz, and it is the
 * bare command with flags. `up` used to be a fourth verb here, sugar for `--cloud`; it was removed
 * because a second spelling of "start the server" is a second thing to explain, and because it read as
 * a per-project command on a server that has never been per-project.
 */
const command = ["build", "promote"].includes(argv[0] ?? "") ? argv[0] : undefined;
let options: CliOptions;
try {
  options = parseCliArgs(command === "promote" ? argv.slice(2) : command ? argv.slice(1) : argv);
} catch (error) {
  fail(error);
}
if (options.help) {
  console.log(helpText(sourceCommand));
  process.exit(0);
}
if (argv.includes("--prod"))
  fail("--prod is not available from the source-backed development launcher");
// The service starts where install ran: this launcher hosts its board on that folder, and the remote
// sign-ins belong to it (ServiceSpec.workingDirectory).
if (options.service) await runServiceCommand(options.service, () => sourceServiceProgram(), options.port, process.cwd());

// Before ANYTHING reads the home directory: the sandbox swaps $HOME for a throwaway, so every piece
// of state after this line — registry, lock, logs, session key, cloud.json — is a disposable copy.
// A re-exec of this same launcher keeps the sandbox it already made, whatever its argv says (adoptSandbox).
const sandbox = adoptSandbox() ?? (options.sandbox ? prepareSandbox() : null);
if (sandbox) process.on("exit", () => cleanupSandbox(sandbox.home));
/** This launcher took over from one whose thread pool froze. */
const replacedFrozen = takeThreadPoolReload();

const internalLaunch =
  process.env.FRIZZ_DIRECT_SUPERVISOR === "1" ||
  process.env.FRIZZ_DAEMON_CHILD === "1" ||
  process.env.FRIZZ_DEV_REEXEC === "1" ||
  process.env.FRIZZ_DEV_CHILD === "1";
const interactiveLaunch =
  !internalLaunch &&
  !options.stop &&
  !options.status &&
  // --link is a QUERY against a running board, not a launch. Counting it as interactive built a
  // progress readout around it, so `frizz-dev --link` printed boot chatter above the URL you asked
  // for — and it would have made the takeover below fire on a command that must never restart anything.
  !options.link &&
  command !== "promote";

const readout = interactiveLaunch
  ? new Readout({ debug: options.debug, version: sourceVersion() })
  : undefined;

/**
 * Where supervisor lifecycle beats print. Normally the boot readout — but a launcher that re-execed
 * itself through Update Frizz has no boot to narrate and still owns the operator's terminal, so it
 * gets a notice-only one rather than falling silent for the rest of the session.
 */
const activityReadout =
  readout ??
  (process.env.FRIZZ_DEV_REEXEC === "1" && process.stdout.isTTY
    ? noticeOnlyReadout({ version: sourceVersion() })
    : undefined);

readout?.plan([
  { key: "workspace", label: "Workspace" },
  ...(options.dev ? [] : [{ key: "artifact", label: "Artifact" }]),
  { key: "server", label: "Server" },
  { key: "browser", label: options.noApp ? "Address" : "Browser" },
]);
readout?.begin("workspace");

let workspace: Workspace;
let launchIntent: ReturnType<typeof resolveLaunchIntent> | undefined;
try {
  const pinned = projectLaunchTargetFromEnvironment(process.env);
  const internal =
    process.env.FRIZZ_DEV_CHILD === "1" ||
    process.env.FRIZZ_DIRECT_SUPERVISOR === "1" ||
    process.env.FRIZZ_DAEMON_CHILD === "1" ||
    process.env.FRIZZ_DEV_REEXEC === "1";
  if (internal && !pinned)
    throw new Error("internal launch is missing its pinned project identity");
  // Resolving a workspace opens this project's database, so check first and name what is wrong. The
  // Node floor is the live half for a real launch: on an unsupported release SQLite SEGFAULTS rather
  // than erroring, and a segfault mid-boot reads as "Frizz is broken" instead of "upgrade Node".
  // `--stop`/`--status` and the repair commands keep the executables-only check, since they only read a
  // status file and signal a process — that list is EMPTY today (nothing shells out to `git` or `tmux`
  // any more; see preflight.ts) and survives as the seam for the next hard dependency.
  if (!internal) {
    if (interactiveLaunch) assertLaunchPrerequisites();
    else assertRequiredExecutables();
  }
  // Running the command never ADOPTS the directory it was run in — see resolveLaunchIntent. A
  // directory that is not already a project hosts the server on Frizz's own stand-in folder and
  // lands on the dashboard.
  let hosted: Workspace | undefined;
  if (!internal) {
    if (options.restart) process.chdir(restartDirectory());
    const query = Boolean(options.status || options.stop || options.link || options.sessions || options.signOut !== undefined);
    const intent = resolveLaunchIntent(undefined, undefined, undefined, { query });
    launchIntent = intent;
    hosted = intent.workspace;
  }
  workspace = internal ? workspaceFromLaunchTarget(pinned!) : hosted!;
} catch (error) {
  // Report ONCE — `fail()` prints too, and doing both showed the operator the same sentence twice
  // under two prefixes, which reads like two separate failures.
  //
  // No project is known yet, so this record goes to the machine-level fallback directory rather than
  // a per-project one. Written directly: there is no logger to own, and none is worth creating for a
  // launch that is already over.
  const fallback = runLogPath();
  appendCrashRecord(
    fallback,
    `workspace resolution failed: ${error instanceof Error ? error.stack ?? error.message : error}`
  );
  if (readout) {
    readout.fail(error instanceof Error ? error.message : String(error), fallback);
    process.exit(1);
  }
  fail(error);
}
// No `process.chdir(workspace.root)` — see the same line in production.ts.
// The project is known now, so this run's log belongs in its state directory, beside every other
// per-project artifact a reader debugging this board already looks at. A forked child inherits the
// parent's path through the environment instead of opening its own.
const logger: Logger = setAmbientLogger(
  process.env.FRIZZ_LOG_FILE
    ? createLogger({ file: process.env.FRIZZ_LOG_FILE, owner: false })
    : createLogger({ file: runLogPath(workspace.stateDir) })
);
attachTerminalMirror(logger, options.debug || process.env.FRIZZ_DEBUG === "1");
// Only the OPERATOR's invocation announces itself. The control-plane child re-enters this same entry
// point with FRIZZ_DEV_CHILD=1 before reaching its own branch below, so without this guard every run
// logged the launcher banner twice — once for the real launch and once for the child.
if (!internalLaunch) {
  logger.info("launcher", `${sourceCommand} starting in ${options.dev ? "source" : "artifact"} mode`);
  logger.info("launcher", `workspace ${workspace.name} (${workspace.root})`);
}
// Only an `open` launch is ABOUT its workspace. Any other is hosted on a project the operator did
// not pick, and naming that one here reads as "this is the project you opened".
readout?.settle("workspace", "done", launchIntent && launchIntent.kind !== "open" ? "dashboard" : workspace.name);
const expectedHealth = { projectId: workspace.id, projectDir: workspace.root };
const launchTarget = workspaceLaunchTarget(workspace);
/** Set when this start's session-epoch advance signed remote devices out; the readout says so. */
let sessionNotice: string | null = null;
/** The keyboard: L for a link, R for the remote-access walkthrough. Held so shutdown can restore the shell. */
let paneHost: PaneHost | null = null;
let accessPane: AccessPane | null = null;
/** How this board is reached from outside — the saved setup, the transport, the origin. Built once the supervisor listens. */
let remote: RemoteController | null = null;

// The supervisor validates every generation by forking this same source entry with a private marker.
// That disposable child boots only the HTTP/Vite control plane; it must never recursively supervise.
if (process.env.FRIZZ_DEV_CHILD === "1") {
  const token = projectLaunchOwnerTokenFromEnvironment(process.env);
  if (!token) throw new Error("dev child is missing project launch ownership");
  verifyProjectLaunchDelegate(workspaceLaunchTarget(workspace), token);
  const { runDevControlPlaneChild } = await import(
    "@frizz/server/dev-supervisor"
  );
  await runDevControlPlaneChild();
  await new Promise<never>(() => {});
}

function supervisorEnvironment(target: ProjectLaunchTarget, token: string): NodeJS.ProcessEnv {
  return projectLaunchEnvironment(
    {
      ...process.env,
      FRIZZ_DIRECT_SUPERVISOR: "1",
      // Every descendant appends to THIS run's log. That is what lets the control-plane child stay
      // silent on the terminal without its records being lost.
      ...logEnvironment(logger, options.debug ? "debug" : "info"),
      ...(options.debug ? { FRIZZ_DEBUG: "1" } : {}),
    },
    target,
    token
  );
}

/**
 * Replace this launcher with `artifact`'s own, as its supervisor, keeping this pid. The tokenized launch
 * lease stays in the environment across execve; SQLite and provider-side sessions are project resources
 * and are never copied or torn down for this handoff. POSIX only: callers check `process.execve`.
 */
function execArtifactSupervisor(
  artifact: FrizzArtifact,
  port: number,
  target: ProjectLaunchTarget,
  token: string,
  base: NodeJS.ProcessEnv
): never {
  const env = projectLaunchEnvironment(
    {
      ...base,
      FRIZZ_DEV_REEXEC: "1",
      FRIZZ_SOURCE_DIR: sourceLabel(),
      FRIZZ_STABLE_ARTIFACT: artifact.digest,
    },
    target,
    token
  );
  delete env.FRIZZ_DEV_CHILD;
  delete env.FRIZZ_DEV_PORT;
  process.execve!(
    process.execPath,
    [process.execPath, ...durableReexecArgs({ entry: join(artifact.runtimeDir, "src", "index.js"), port })],
    env
  );
  throw new Error("execve returned");
}

async function runSupervisor(
  port: number,
  inheritedToken?: string | null,
  pinnedArtifactDigest?: string
): Promise<never> {
  // Keep build/promote/status/stop usable for repair on a partially provisioned machine, but never
  // let a control-plane server start when its mandatory local tools are unavailable.
  assertLaunchPrerequisites();
  const target = workspaceLaunchTarget(workspace);
  const token =
    inheritedToken ?? projectLaunchOwnerTokenFromEnvironment(process.env);
  if (!token) throw new Error("supervisor launch is missing project ownership");
  const launchOwner = adoptProjectLaunchOwner(target, token, "supervisor");
  const supervisorEnv = supervisorEnvironment(target, launchOwner.token);
  const selectedArtifact = options.dev
    ? undefined
    : pinnedArtifactDigest ?? process.env.FRIZZ_STABLE_ARTIFACT
    ? readFrizzArtifact(
        pinnedArtifactDigest ?? process.env.FRIZZ_STABLE_ARTIFACT!,
        defaultArtifactRoot()
      )
    : await ensureStableFrizzArtifact(
        workspace.stateDir,
        sourceWorkspaceDir(),
        defaultArtifactRoot()
      );
  if (selectedArtifact) assertArtifactHostCompatible(selectedArtifact);
  const { createSupervisorShutdownHandler, devReexecEnv, startDevSupervisor } = await import(
    "@frizz/server/dev-supervisor"
  );
  let supervisor: Awaited<ReturnType<typeof startDevSupervisor>>;
  /** Compares the checkout with the running build; only the artifact route has one. */
  let sourceUpdate: SourceUpdateProbe | undefined;
  /** The build a reload in place comes back on: the one being served, never a newer promoted one. */
  let servingArtifact = selectedArtifact;
  const sourceReloadArgv = [process.execPath, ...durableReexecArgs({ entry: process.argv[1], port, dev: true })];
  const stableOptions = selectedArtifact
    ? (() => {
        let updateRollbackArtifact: typeof selectedArtifact | undefined;
        // What an update's build is doing while the running child keeps serving, for the board's update
        // button (dev-supervisor.ts updateProgress). Undefined outside that build.
        let preparing: UpdatePrepareProgress | undefined;
        let firstChildLaunch = true;
        // The build the control-plane child serves, which is what an update is measured against.
        let runningArtifact = selectedArtifact;
        const probe = createSourceUpdateProbe({
          running: () => ({
            revision: runningArtifact.manifest.sourceRevision,
            fingerprint: runningArtifact.manifest.sourceFingerprint,
          }),
          observe: () => observeSource(sourceWorkspaceDir()),
          onError: (error) =>
            logger.warn(
              "launcher",
              `could not read the checkout to compare it with the running build: ${error instanceof Error ? error.message : String(error)}`
            ),
        });
        sourceUpdate = probe;
        const selectedChildLaunch = () => {
          // The launcher selected this artifact before starting the foreground supervisor. The first control-plane child is
          // pinned to that verified digest even if source or the durable pointer changes while the
          // supervisor is coming up. Later authenticated restarts intentionally consult promotion.
          const artifact = firstChildLaunch
            ? selectedArtifact
            : readStableArtifact(workspace.stateDir, defaultArtifactRoot());
          firstChildLaunch = false;
          if (!artifact)
            throw new Error(
              "the currently promoted Frizz artifact is missing or failed verification"
            );
          assertArtifactHostCompatible(artifact);
          runningArtifact = artifact;
          servingArtifact = artifact;
          return {
            entry: join(artifact.runtimeDir, "src", "index.js"),
            environment: {
              FRIZZ_STABLE_WEB_DIST: artifact.webDir,
              FRIZZ_STABLE_ARTIFACT: artifact.digest,
              FRIZZ_SCRIPTS_DIR: join(artifact.runtimeDir, "board"),
              // The bundled runtime resolves its worker plugin from the verified artifact closure.
              FRIZZ_WORKER_PLUGIN_DIR: join(artifact.runtimeDir, "cc-worker"),
            },
          };
        };
        // A tab that has not polled since the checkout last matched can still click: building the same
        // source again would only re-exec this launcher onto the build it already serves. Asked as the
        // click arrives, so the page hears "already current" instead of a failure, and again inside the
        // update in case the checkout moved back in between.
        const alreadyCurrent = async () => {
          await probe.refresh();
          return probe.updateAvailable() ? undefined : `Frizz is already running this checkout (${probe.version()})`;
        };
        return {
          childLaunchProvider: selectedChildLaunch,
          watch: false,
          updateAvailable: probe.updateAvailable,
          alreadyCurrent,
          version: probe.version,
          updateVersion: probe.updateVersion,
          // A fresh reading of the checkout. The probe already rereads it on any status older than 5s, so
          // this only makes the click's answer certain to postdate the click.
          checkForUpdate: () => probe.refresh(),
          updateProgress: () => preparing,
          updateRestart: async () => {
            const current = await alreadyCurrent();
            if (current) return { state: "failed" as const, message: current };
            // Build and verify before touching the healthy child. No source edit can enter this path.
            // An unverifiable current artifact leaves us without a rollback target but does not
            // block the update — see promoteCurrentSourceArtifact.
            const build = UPDATE_BUILD_STEPS.map((step) => ({ ...step, state: "todo" as const }));
            preparing = { startedAt: Date.now(), installed: true, runtimes: {}, build };
            const stepStarts = new Map<ArtifactBuildStep, number>();
            try {
              const { previous } = await promoteCurrentSourceArtifact(
                workspace.stateDir,
                sourceWorkspaceDir(),
                defaultArtifactRoot(),
                {
                  onProgress: (message) => logger.info("artifact", message),
                  onStep: (key, state) => {
                    const step = build.find((candidate) => candidate.key === key);
                    if (!step) return;
                    const now = Date.now();
                    if (state === "live") {
                      Object.assign(step, { state, startedAt: now });
                      stepStarts.set(key, now);
                      return;
                    }
                    Object.assign(step, { state, endedAt: now });
                    // Each step's time in the log (2026-12-01, #128): an update whose build took 16s on a
                    // change that replays in 4s left nothing behind to say which step was slow.
                    const startedAt = stepStarts.get(key);
                    if (startedAt !== undefined)
                      logger.info("artifact", `${step.label}: ${state} in ${((now - startedAt) / 1000).toFixed(1)}s`);
                  },
                }
              );
              updateRollbackArtifact = previous;
              return { state: "ready" as const };
            } catch (error) {
              return {
                state: "failed" as const,
                message: error instanceof Error ? error.message : String(error),
              };
            } finally {
              preparing = undefined;
            }
          },
          rollbackUpdate: () => {
            if (!updateRollbackArtifact) return;
            promoteFrizzArtifact(
              workspace.stateDir,
              updateRollbackArtifact.digest,
              defaultArtifactRoot()
            );
            updateRollbackArtifact = undefined;
          },
          ...(typeof process.execve === "function"
            ? {
                durableReexec: () => {
                  // Update & Restart promotes a complete deployed CLI/runtime, not merely the
                  // child HTTP entry. Replace this owner with that immutable CLI so
                  // server/supervisor fixes take effect too.
                  const artifact = readStableArtifact(
                    workspace.stateDir,
                    defaultArtifactRoot()
                  );
                  if (!artifact)
                    throw new Error(
                      "the promoted Frizz artifact is missing or failed verification"
                    );
                  assertArtifactHostCompatible(artifact);
                  // execve keeps this pid and this terminal, so the successor announces itself below
                  // once its first child is up. Saying it here too covers the window in between, which
                  // is the whole build-and-boot of a new artifact.
                  activityReadout?.notice(
                    "progress",
                    "Updating",
                    `reloading this launcher in place on ${probe.label({ revision: artifact.manifest.sourceRevision, fingerprint: artifact.manifest.sourceFingerprint })}`
                  );
                  // The successor takes the tunnel over, so hand it back rather than leaving it. execve
                  // keeps this pid and its children, so a cloudflared left running here would outlive
                  // every handle to it — nothing in the new image knows it exists, and stopping the
                  // board would strand it pointed at a port nobody serves.
                  remote?.stop();
                  execArtifactSupervisor(artifact, port, target, launchOwner.token, supervisorEnv);
                },
              }
            : {}),
        };
      })()
    : {
        // --dev is intentionally the only route that can boot source plus Vite/HMR.
        watch: true,
        // A launcher-source edit reloads this launcher in place, as an internal launch like an
        // update's (durableReexecArgs), never with the command line it was started with.
        reloadArgv: sourceReloadArgv,
      };
  // Persisted beside the project's other state so a restart does not sign every device out.
  // Always, not only when public: the origin can be switched on later (press R), and a phone signed
  // in through one name stays signed in through the next. Loading it also applies SESSION_EPOCH, which
  // signs out every device from before a security bump, once.
  const sessions = loadSessionState(workspace.stateDir);
  const epochRecord = sessionEpochLogLine(sessions.advance, sessions.signedOut);
  if (epochRecord) logger.warn("launcher", epochRecord);
  sessionNotice = sessionEpochNotice(sessions.signedOut);
  try {
    // First run only. Asking here rather than at import keeps the question off every other launch.
    supervisor = await startDevSupervisor({
      port,
      host: LOOPBACK_BIND_HOST,
      allowedHosts: [],
      command: sourceCommand,
      // A spent code repaints the open QR pane as stale, so nobody photographs a dead link.
      onCodeConsumed: () => accessPane?.markConsumed(),
      onDeviceSignedIn: ({ label, devices }) => activityReadout?.notice("done", "Remote", `${label} signed in · ${remoteDevicesLine(devices)}`),
      onDeviceSignedOut: ({ label, devices }) =>
        activityReadout?.notice("done", "Remote", label === null ? "Every remote device signed out" : `${label} signed out · ${remoteDevicesLine(devices)}`),
      sessionKey: sessions.key,
      rotateSessionKey: sessions.rotateKey,
      sessionDirectory: sessions.directory,
      cwd: workspace.root,
      env: supervisorEnv,
      stateDir: workspace.stateDir,
      launchTarget: target,
      launchOwnerToken: launchOwner.token,
      ...stableOptions,
      ...(canReplaceProcess
        ? {
            replaceSelf: () => {
              paneHost?.dispose();
              remote?.stop();
              const base = { ...supervisorEnv, ...threadPoolReloadEnv };
              if (servingArtifact) execArtifactSupervisor(servingArtifact, port, target, launchOwner.token, base);
              process.execve!(process.execPath, sourceReloadArgv, devReexecEnv(base));
            },
          }
        : {}),
      // This file IS frizz-dev: it only ever runs from a source checkout, and the published bin is
      // src/production.ts (scripts/build-package.mjs maps "frizz.js" to it). So reaching here means
      // a development build, on BOTH routes — the artifact one as much as `--dev`. The web client
      // cannot work that out for itself, because the artifact route serves a Vite PRODUCTION bundle
      // where `import.meta.env.DEV` is statically false. Stated after the spread so no launch-mode
      // option can quietly take it away.
      dev: true,
      // The terminal that owns the board says so when the board goes down and comes back. Restart
      // Frizz and Update Frizz are clicked in a browser and a control-plane crash is clicked by
      // nobody, so without this the foreground process is the last place to learn what happened.
      onActivity: (event) => renderSupervisorActivity(activityReadout, event),
      // Every child leaves the terminal as it found it at its own fork, and the first one was forked
      // before the keyboard went raw — so without this R stopped working after the first restart.
      onChildExit: () => paneHost?.reclaim(),
    });
    // A saved setup comes back, but no sign-in link is minted with it: one is minted only when asked for,
    // with L or --link (src/production.ts says why).
    remote = createRemoteController({ host: supervisor, port, log: logger, say: (message) => console.error(`frizz: ${message}`) });
    try {
      await remote.serveSaved();
    } catch (error) {
      // A saved setup that cannot come up must not take the board down with it: the board still serves
      // loopback, the readout says so, and R offers the setup again.
      const message = error instanceof Error ? error.message : String(error);
      logger.error("remote", message);
      console.error(`frizz: the saved remote setup could not start: ${message}`);
    }
    {
      accessPane = createAccessPane({ issue: () => supervisor.issueAccessLink(), onUnavailable: () => activityReadout?.notice("failed", "Link", NO_LINK_NOTICE) });
      // R: the server's menu, or this launcher's own for a server that does not draw one (remote-menu.ts).
      const remotePane = createRemoteMenu({
        port,
        token: launchOwner.token,
        sandbox: sandbox !== null,
        supervisor,
        remote: () => remote,
        onChanged: (config) => logger.info("remote", config ? `reached at https://${config.hostname}` : "localhost only"),
        // The readout above the pane still names the setup this launch started with; say the new one under it.
        onClosedAfterChange: (config) => activityReadout?.notice("done", "Remote", remoteReachedLine(config)),
        onOpened: (by, why) => logger.info("remote", by === "server" ? "R: the server drew the menu" : `R: this launcher's own menu, since ${why}`),
      });
      paneHost = installPaneHost({
        bindings: { l: accessPane, L: accessPane, r: remotePane, R: remotePane },
        // A notice written while a pane has the screen lands across the pane and is gone when it closes.
        onOpen: () => activityReadout?.hold(),
        onClose: () => activityReadout?.release(),
      });
    }
  } catch (error) {
    launchOwner.release();
    throw error;
  }
  watchThreadPool({
    ...(canReplaceProcess ? { reload: (reason) => supervisor.reloadInPlace(reason) } : {}),
    warn: (message) => logger.warn("launcher", message),
    reloaded: replacedFrozen,
  });
  const stop = createSupervisorShutdownHandler({
    close: () => supervisor.close(),
    force: () => supervisor.forceStop(),
    release: () => {
      launchOwner.release();
    },
    // The first signal answers on the spot. A drain can take seconds (the child gets a bounded stop,
    // then the proxy closes), and until 2026-08-25 nothing printed during it — so an operator whose
    // Ctrl-C had been received saw exactly what one whose Ctrl-C had been lost saw, and mashed the key.
    // The log line stamps when the stop actually arrived, which is the one fact a later report needs.
    onStop: (restart) => {
      logger.info("launcher", stopLogLine(restart));
      activityReadout?.notice("progress", "Stopping", "draining the control plane — press ctrl-c again to force");
    },
    exit: (code, restart) => {
      // Say the board stopped, and where the complete record of the run it just ended can be read.
      logger.info("launcher", `stopped with code ${code}`);
      // Before the farewell, or the operator's shell is left in raw mode echoing nothing.
      paneHost?.dispose();
      // Down with the board: leaving cloudflared running would keep the hostname resolving to a 530.
      remote?.stop();
      process.stdout.write(farewell({ code, restart, command: sourceCommand, ...(logger.file ? { log: tildePath(logger.file, homedir()) } : {}) }));
      exitLauncher(code);
    },
    error: (line) =>
      logger.error("supervisor", line.startsWith("[frizz] ") ? line.slice(10) : line),
  });
  // SIGHUP is what closing a terminal sends, and Node's default action for it is to die on the spot —
  // so without this the launcher was killed WITHOUT running `stop`, and the control-plane child (which
  // sits in its own process group, so the tty never signals it directly) was orphaned still holding the
  // port. That is the whole reason an "always foreground" board could outlive its terminal and need
  // `--stop` to reach. Verified on a live board: launcher pgid 31700, child pgid 31704, same tty.
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
  void supervisor.stopRequested.then(stop);
  await supervisor.firstBoot;
  // A cold launch that fell back to this build handed its port over still reserved, and printed no
  // address: the launcher that would have printed it was replaced before the board was up. An older
  // saved build ignores this and keeps the reservation until it exits, which only guards the port it serves.
  if (process.env.FRIZZ_FALLBACK_LAUNCH === "1") {
    delete process.env.FRIZZ_FALLBACK_LAUNCH;
    releaseOwnPortReservation(port);
    const url = `http://127.0.0.1:${port}${slugPath()}`;
    logger.info("launcher", `started Frizz at ${url} for ${workspace.root}`);
    console.log(`frizz: local: ${url}`);
  }
  const heldSessions = liveSessions(sessions.directory).length;
  if (heldSessions > 0) activityReadout?.notice("done", "Remote", `${remoteDevicesLine(heldSessions)} · R lists them`);
  // The re-exec'd generation prints no boot block (it is not an interactive launch), so this one line
  // is the only thing that tells the operator the handoff finished. Two different things arrive here:
  // Update Frizz execs into a promoted artifact and names its digest, while `--dev` re-execs this
  // launcher whenever its own source changes, where there is no artifact and nothing was updated.
  if (process.env.FRIZZ_DEV_REEXEC === "1") {
    const digest = process.env.FRIZZ_STABLE_ARTIFACT;
    if (digest && !replacedFrozen) {
      // The commit is the name a person knows the build by; the digest stays for matching it to the cache.
      const commit = sourceUpdate?.version();
      const named = commit ? `${commit} · ` : "";
      activityReadout?.notice("done", "Updated", `now serving ${named}build ${digest.slice(0, 12)}`);
    }
    else activityReadout?.notice("done", "Restarted", "this launcher reloaded itself in place");
  }
  persistLauncher(workspace, port, sourceWorkspaceDir());
  return await new Promise<never>(() => {});
}

// A legacy detached supervisor or durable re-exec re-enters here after launcher source changes. It must rebuild
// its watcher in-place without competing with its own global lock or trying to open another window.
if (
  process.env.FRIZZ_DIRECT_SUPERVISOR === "1" ||
  process.env.FRIZZ_DAEMON_CHILD === "1" ||
  process.env.FRIZZ_DEV_REEXEC === "1"
) {
  if (!options.port) fail("internal supervisor launch is missing --port");
  await runSupervisor(
    options.port,
    projectLaunchOwnerTokenFromEnvironment(process.env)
  );
}

if (command === "build") {
  try {
    const artifact = await buildFrizzArtifact(
      sourceWorkspaceDir(),
      defaultArtifactRoot(),
      { onProgress: (message) => logger.info("artifact", message) }
    );
    logger.info("artifact", `built ${artifact.digest}`);
    console.log(`built Frizz artifact ${artifact.digest}`);
    console.log(`web: ${artifact.webDir}`);
    process.exit(0);
  } catch (error) {
    logger.error(
      "artifact",
      `build failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`
    );
    fail(error);
  }
}

if (command === "promote") {
  try {
    const digest = argv[1];
    if (!digest) throw new Error("usage: frizz-dev promote <artifact-digest>");
    const pointer = promoteFrizzArtifact(
      workspace.stateDir,
      digest,
      defaultArtifactRoot()
    );
    console.log(
      `promoted Frizz artifact ${pointer.current}${
        pointer.previous ? ` (rollback ${pointer.previous})` : ""
      }`
    );
    process.exit(0);
  } catch (error) {
    fail(error);
  }
}

async function existingHealth() {
  const ports = new Set<number>();
  const authoritative = readProjectLaunchOwner(workspace.stateDir);
  const owner = liveWorkspaceOwner(workspace.stateDir, launchTarget);
  if (
    authoritative &&
    (authoritative.state === "draining" ||
      processGenerationIsStale(authoritative))
  ) {
    return {
      port: undefined,
      health: null,
      owner: null,
      launchOwner: authoritative,
    };
  }
  const expected = expectedOwnerHealth(launchTarget, authoritative);
  if (owner) ports.add(owner.port);
  const preferred = readPreferredPort(workspace.stateDir);
  if (preferred) ports.add(preferred);
  for (const port of ports) {
    const health = await probeFrizz(port, expected);
    if (health) return { port, health, owner, launchOwner: authoritative };
  }
  return { port: undefined, health: null, owner, launchOwner: authoritative };
}

async function claimProjectLaunch(): Promise<
  ProjectLaunchLease | { reusePort: number }
> {
  const target = workspaceLaunchTarget(workspace);
  const deadline = Date.now() + 10_000;
  let lastOwner = readProjectLaunchOwner(workspace.stateDir);
  for (;;) {
    const attempt = tryAcquireProjectLaunchOwner(target, "launcher");
    if (attempt.kind === "acquired") return attempt.lease;
    lastOwner = attempt.owner ?? lastOwner;
    const existing = await existingHealth();
    if (existing.health && existing.port) return { reusePort: existing.port };
    if (Date.now() >= deadline) {
      const detail = lastOwner
        ? `${lastOwner.role} pid ${lastOwner.pid} owns startup but did not become ready`
        : "another launcher is still publishing project ownership";
      throw new Error(
        `${detail}; retry, inspect frizz-dev status, or stop the exact owner with frizz-dev stop`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Hand the operator the running board and print the block that stays on screen.
 *
 * Exactly ONE address appears here, and it is the one to open. The old readout printed the control
 * plane's private child port as well ("server on http://127.0.0.1:51739") — two ports, no indication
 * which was real. That port is an implementation detail and now goes to the log only.
 */
/**
 * This project's URL segment, registering it with the machine if it has not been seen before.
 *
 * `/` is the project grid now, so a board lives at `/<slug>` — including the board we are about to
 * launch. Registration is idempotent: an id already in the registry keeps the slug it was given.
 */
function ownSlug(): string | undefined {
  try {
    return registerProject(
      {
        dir: workspace.root,
        id: workspaceLaunchTarget(workspace).projectId,
        remoteOwner: resolveProjectLabel(workspace.root)?.split("/")[0],
      },
      homedir()
    ).entry?.slug;
  } catch {
    // The registry is an INDEX. If it cannot be written, opening the board unprefixed still works.
    return undefined;
  }
}

/**
 * Where a Frizz that could already be serving this project would be listening.
 *
 * An explicit `--port` is asked FIRST, for the same reason the well-known ones are asked at all: if a
 * Frizz is already serving this project there, joining it is the answer and starting a rival is not.
 * Without it `--port N` skipped the join outright and then died at allocation, because the port it was
 * told to use was held by the very server it should have been using. Next is the port the machine's
 * running server published (liveMachineServerPort), so a board started with `--port` elsewhere is found
 * by a launch that was not given it.
 */
function joinCandidatePorts(): number[] {
  return [
    ...new Set(
      [
        options.port,
        liveMachineServerPort(workspace.stateDir),
        DEFAULT_DEV_PORT,
        fallbackPort(DEFAULT_DEV_PORT),
      ].filter(
        (candidate): candidate is number => candidate !== undefined
      )
    ),
  ];
}

/**
 * A frizz-dev already running on this machine, serving THIS project under its own slug.
 *
 * The same client-not-a-server move the published launcher makes, and it matters more here: this is
 * the command the maintainer actually runs, in four repositories. Without it a second `frizz-dev`
 * would start a second server rather than joining the one that is already serving every project.
 *
 * The identity check is the launcher's own handshake minus the owner proof — that proof is keyed to a
 * launch LEASE and a client holds none. What a client needs to know is that this port serves ITS id
 * from ITS directory, which is exactly what the id and dir answer.
 */
async function joinRunningFrizz(): Promise<
  { port: number; slug?: string } | undefined
> {
  // A launch about no project (hosted on Frizz's own folder) joins THE server, whichever project it
  // was launched from: the one this frizz root's machine record names, proved by its boot id.
  // So does `status` in a folder the project list does not have. It only reads, so it looks the project up
  // where a launch registers it.
  const listed = options.status ? findById(workspace.id)?.slug : undefined;
  if (isHostWorkspace(workspace) || (options.status && !listed)) {
    const machine = liveMachineServer(workspace.stateDir);
    if (!machine) return undefined;
    for (const port of joinCandidatePorts()) {
      const health = await readFrizzHealth(port, fetch, JOIN_PROBE_TIMEOUT_MS);
      if (health?.bootId === machine.bootId) return { port };
    }
    return undefined;
  }
  const slug = listed ?? ownSlug();
  if (!slug) return undefined;
  const target = workspaceLaunchTarget(workspace);
  for (const port of joinCandidatePorts()) {
    if (
      await probeFrizz(
        port,
        {
          projectId: target.projectId,
          projectDir: target.projectDir,
          slug,
        },
        fetch,
        JOIN_PROBE_TIMEOUT_MS
      )
    )
      return { port, slug };
  }
  return undefined;
}

/**
 * Say it on screen when this launch is about to become the machine's SECOND Frizz.
 *
 * Falling past the join is right when nothing is running and wrong in every other case: two Frizzes
 * means two schedulers, and one board's timers and recurring prompts firing twice. Until now the only
 * trace was `machine server address is held by a live frizz …; leaving it` in a per-project log file,
 * printed by the child a full twenty seconds after the launcher had already committed — so what the
 * operator saw was a clean startup banner on a port they did not ask for.
 */
async function warnAboutStartingASecondFrizz(): Promise<void> {
  for (const port of joinCandidatePorts()) {
    if (await canBindPort(port)) continue;
    const detail = `port ${port} is in use but did not answer for ${workspace.root}; starting a SECOND Frizz`;
    logger.warn("launcher", detail);
    console.warn(`warning: ${detail}`);
    return;
  }
}

let cachedSlugPath: string | undefined;
/**
 * Where to land: this project's board, the grid, or the grid with a directory to ask about.
 *
 * `?add=` is a REQUEST, not a registration — nothing on disk changes until the operator confirms on
 * the page. That is the whole point of the change: a command typed in the wrong terminal must not
 * leave a permanent card behind.
 */
function slugPath(): string {
  if (cachedSlugPath === undefined) {
    if (launchIntent?.kind === "grid") cachedSlugPath = "/";
    else if (launchIntent?.kind === "offer")
      cachedSlugPath = `/?add=${encodeURIComponent(launchIntent.directory)}`;
    else {
      const slug = ownSlug();
      cachedSlugPath = slug ? `/project/${slug}` : "";
    }
  }
  return cachedSlugPath;
}

async function openOrPrint(
  port: number,
  reused: boolean,
  path = "",
  /** What runs a board this command just restarted (InstalledService.name). */
  restarted?: string
): Promise<void> {
  const url = `http://127.0.0.1:${port}${path}`;
  const home = homedir();
  logger.info("launcher", `${restarted ? "restarted" : reused ? "reusing" : "started"} Frizz at ${url} for ${workspace.root}`);
  if (reused) {
    // Nothing was built and nothing was started. Settle those steps for what they are, or a reuse
    // paints as a cold boot whose artifact and server rows simply never happened.
    if (!restarted) readout?.settle("artifact", "skipped", "server already running");
    readout?.settle("server", "done", restarted ? `port ${port}` : `already running on port ${port}`);
  }
  let browser: string | undefined;
  if (!options.noApp) {
    readout?.begin("browser", options.appMode ? "requesting app window" : "requesting default browser");
    try {
      if (options.appMode) {
        await launchApp(url, { dataPath: join(workspace.stateDir, "browser-profile") });
        browser = reused ? "focused the Frizz app window" : "opened the Frizz app window";
      } else {
        await launchBrowserTab(url);
        browser = "opened in your default browser";
      }
      logger.info("launcher", browser);
    } catch (error) {
      browser = `could not open the ${options.appMode ? "app window" : "default browser"} — open the address above`;
      logger.warn("launcher", `${browser}: ${error instanceof Error ? error.message : error}`);
    }
    readout?.settle("browser", "done", browser);
  } else {
    readout?.settle("browser", "done", url);
  }

  // A reuse did not choose how this server is reached, so it asks the server rather than claim anything.
  const joined = reused ? describeReopened(await (restarted && readCloudConfig() ? awaitRemoteLink(port) : readRemoteLink(port)), sourceCommand, { restarted }) : undefined;
  const publicAddress = joined ? joined.address : remote?.origin() && `${remote.origin()}/`;
  const warnings: string[] = joined?.warning ? [joined.warning] : [];
  if (restartWarning) warnings.push(restartWarning);
  if (sandbox) warnings.push(`Sandbox: everything here is throwaway (${sandbox.home}) and is deleted when this terminal closes.`);
  if (sessionNotice && !reused) warnings.push(sessionNotice);
  // Claude Code deletes an idle session's file after `cleanupPeriodDays`, and with it the thread's whole
  // conversation; Frizz cannot keep it, only say so while there is still time to raise the period. A
  // throwaway sandbox has no history worth keeping. It reads the machine-wide period, not the launch
  // directory's: one Frizz serves every project, and Claude Code's sweep deletes every project's files
  // whichever directory a process starts in (claude-retention.ts).
  const retentionWarning = sandbox ? undefined : claudeRetentionWarning(claudeTranscriptRetention({}), claudeUserSettingsFile({}), (path) => tildePath(path, home));
  if (retentionWarning) warnings.push(retentionWarning);
  if (!readout) {
    // `--status`, internal launches and pipes keep the plain, parseable records.
    console.log(`${restarted ? "restarted" : reused ? "reusing" : "started"} Frizz for ${workspace.root}`);
    console.log(`source: ${sourceLabel()}`);
    console.log(url);
    if (publicAddress) console.log(publicAddress);
    for (const warning of warnings) console.log(warning);
    return;
  }
  readout.ready(
    [
      { label: "Local", value: boardAddress(url), accent: true },
      ...(publicAddress ? [{ label: "Public", value: publicAddress, accent: true }] : []),
      ...(launchIntent && launchIntent.kind !== "open"
        ? []
        : [{ label: "Project", value: `${workspace.name} — ${tildePath(workspace.root, home)}` }]),
      { label: "Source", value: tildePath(sourceLabel(), home) },
      ...(logger.file ? [{ label: "Logs", value: tildePath(logger.file, home) }] : []),
    ],
    joined
      ? // This launch owns nothing and exits immediately, so ctrl-c, L and R would do nothing here.
        joined.hint
      : options.debug
        ? undefined
        : publicAddress
          ? `press L for a sign-in link · R to change how this board is reached · ctrl-c to stop`
          : `press R to reach this board from a phone or another machine · ctrl-c to stop`,
    {
      ...(restarted ? { status: `restarted on port ${port}` } : reused ? { status: `already running on port ${port}` } : {}),
      ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
    }
  );
}

// Why a stop is safe, said correctly. There is no multiplexer: a Claude thread's worker lives in a
// broker daemon and a Codex thread's in the app-server daemon, each forked `detached: true` into its
// own process group, so stopping the board never signals them and a turn in flight keeps running.
// This line used to claim tmux preserved them, which has been false since the runtime moved and had
// operators reaching for a pane that does not exist.
function stoppedMessage(projectDir: string): string {
  return `stopped Frizz for ${projectDir}; detached agent daemons were preserved`;
}

/**
 * The board `stop`, `link`, `sessions` and `sign-out` act on: the one a launch typed here would join. One
 * server serves every project, so the folder does not choose it, and its record is usually under another
 * project's state, where these commands used not to look.
 */
async function controlTarget(): Promise<LaunchControlTarget> {
  return await resolveLaunchControlTarget({ stateDir: workspace.stateDir, target: launchTarget, ports: joinCandidatePorts() });
}

async function stopWorkspace(control: LaunchControlTarget, restart?: RestartRunner): Promise<StopProjectLaunchResult> {
  return await stopProjectLaunch({
    stateDir: control.stateDir,
    target: control.target,
    ...(restart ? { restart } : {}),
    fallbackPort: async () => (control.host ? (await existingHealth()).port : undefined),
    onSlow: () => (readout ? readout.detail("server", "waiting for the running board to stop") : console.error(`frizz: ${STOP_SLOW_MESSAGE}`)),
  });
}

/** Why this terminal runs a board the login service was to start (restartFrizz). */
let restartWarning: string | undefined;
/** The port of the board a restart stopped, which this terminal's takes again (restartPort). */
let restartedPort: number | undefined;
/** The build a restart made before it stopped the board. The launch serves this one: the checkout may have changed since, and no longer build. */
let restartArtifact: Awaited<ReturnType<typeof prepareArtifact>> | undefined;

/** `restart` (restartFrizz). Returns when this terminal should run the board, and exits once the login service does. */
async function restartWorkspace(asked: NonNullable<CliOptions["restart"]>): Promise<void> {
  const restarted = await restartFrizz({
    ...asked,
    launches: sourceServiceLaunches(),
    service: { stateDir: frizzPaths().state },
    command: sourceCommand,
    terminal: process.stdout.isTTY === true,
    stop: async (next) => {
      // Built before anything stops, so a build that fails leaves the board that was running alone.
      if (!options.dev) restartArtifact = await prepareArtifact({ lastBuild: false });
      const control = await controlTarget();
      restartedPort = await restartPort(control, options.port);
      readout?.begin("server", "stopping the running board");
      const { kind } = await stopWorkspace(control, next);
      logger.info("launcher", kind === "stopped" ? "restart: stopped the running board" : "restart: no board was running");
    },
    onServiceStart: () => readout?.detail("server", "starting from the login service"),
    find: joinRunningFrizz,
  });
  if (restarted.by === "terminal") {
    restartWarning = restarted.warning;
    if (restartWarning) logger.warn("launcher", restartWarning);
    return;
  }
  await openOrPrint(restarted.board.port, true, slugPath(), restarted.service);
  process.exit(0);
}

/** Set when the checkout did not build and the launch starts the build this workspace last selected. */
let servingLastBuild = false;

/** `lastBuild: false` for a restart, which must not stop a running board to start an older build. */
async function prepareArtifact({ lastBuild = true }: { lastBuild?: boolean } = {}): Promise<Awaited<ReturnType<typeof ensureStableFrizzArtifact>>> {
  readout?.begin("artifact", "checking for a verified build");
  const artifact = await ensureStableFrizzArtifact(
    workspace.stateDir,
    sourceWorkspaceDir(),
    defaultArtifactRoot(),
    {
      onProgress: (message) => {
        logger.info("artifact", message);
        readout?.detail("artifact", message.toLowerCase());
      },
      // Someone at a terminal sees the build fail and can fix it. The login service has nobody.
      ...(process.stdout.isTTY || !lastBuild
        ? {}
        : {
            onServingLastBuild: (error, build) => {
              servingLastBuild = true;
              const revision = build.manifest.sourceRevision?.slice(0, 9);
              logger.error("artifact", `build failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
              const notice = `the current source does not build, so this starts the build it last selected${revision ? ` (${revision})` : ""}; fix the source, then update or restart Frizz`;
              logger.warn("artifact", notice);
              console.warn(`frizz: ${notice}`);
            },
          }),
    }
  );
  assertArtifactHostCompatible(artifact);
  readout?.settle("artifact", "done", artifact.digest.slice(0, 12));
  return artifact;
}

try {
  if (options.stop) {
    const control = await controlTarget();
    const { kind } = await stopWorkspace(control);
    console.log(kind === "not-running" ? `Frizz is not running for ${workspace.root}` : stoppedMessage(control.target.projectDir));
    process.exit(0);
  }

  if (options.sessions || options.signOut !== undefined) {
  // Reads and writes the RUNNING board's session directory, so there is nothing useful to say when
  // no board is up — starting one here would create an empty directory and answer a different question.
  const control = await controlTarget();
  const running = liveWorkspaceOwner(control.stateDir, control.target);
  if (!running?.port) {
    console.error("frizz: no board is running");
    process.exit(1);
  }
  if (options.signOut !== undefined) await signOutSession(running.port, options.signOut);
  await listSessions(running.port);
}
if (options.link) {
    // Mint from the RUNNING board rather than starting one. This is the answer for a board running
    // detached or in someone else's terminal, where the interactive QR pane cannot install — without
    // it, "I need another code" means restarting the server, which is absurd.
    const control = await controlTarget();
    const running = liveWorkspaceOwner(control.stateDir, control.target);
    if (!running?.port) {
      console.error("frizz: no board is running");
      process.exit(1);
    }
    const response = await fetch(`http://127.0.0.1:${running.port}${SUPERVISOR_ACCESS_CODE_PATH}`, {
      method: "POST",
      headers: { origin: `http://127.0.0.1:${running.port}` },
    }).catch(() => undefined);
    if (!response?.ok) {
      const detail = response ? (await response.json().catch(() => undefined))?.error : undefined;
      console.error(`frizz: ${detail ?? "could not mint an access link"}`);
      process.exit(1);
    }
    const { url } = (await response.json()) as { url: string };
    // The QR first: the whole point of a link is to reach a phone, and nobody types forty characters.
    // The window gets the glyph-free code when the terminal does not draw block elements itself and it
    // fits above the blank line, the URL and the prompt that follow it (see qr.ts).
    if (process.stdout.isTTY) for (const row of renderQrLines(url, { area: qrAreaOf(process.stdout, { indent: 2, rows: 3 }) })) console.log(`  ${row}`);
    console.log(process.stdout.isTTY ? `\n  ${url}` : url);
    process.exit(0);
  }

  if (options.restart) await restartWorkspace(options.restart);

  let before = await existingHealth();

  if (options.status) {
    if (before.health && before.port) {
      const needsAttention = supervisorNeedsAttention(before.owner);
      console.log(
        `${needsAttention ? "degraded" : "running"}: http://127.0.0.1:${
          before.port
        }`
      );
      console.log(`workspace: ${before.health.projectDir}`);
      console.log(`source: ${sourceLabel()}`);
      if (before.owner?.artifactDigest)
        console.log(`artifact: ${before.owner.artifactDigest}`);
      console.log(`supervisor pid: ${before.owner?.pid ?? "unknown"}`);
      if (needsAttention) {
        console.log(
          `detail: ${
            before.owner?.message ?? `supervisor is ${before.owner?.state}`
          }`
        );
        process.exitCode = 1;
      }
      // What the board says about leaving this machine (packages/server/src/away-check.ts).
      const token = readProjectLaunchOwner(workspace.stateDir)?.token;
      const checks = token
        ? await askMachineChecks(before.port, token, { command: sourceCommand, color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR })
        : undefined;
      if (checks?.length) console.log(["", ...checks].join("\n"));
    } else if (before.owner) {
      console.log(
        `broken: supervisor pid ${before.owner.pid} is ${
          before.owner.state ?? "alive"
        } but port ${before.owner.port} is unhealthy`
      );
      if (before.owner.message) console.log(`detail: ${before.owner.message}`);
      process.exitCode = 1;
    } else if (before.launchOwner) {
      console.log(
        `broken: ${before.launchOwner.role} pid ${before.launchOwner.pid} owns launch in ${before.launchOwner.state} state without a healthy control plane`
      );
      if (before.launchOwner.delegates.length > 0) {
        console.log(
          `detail: waiting for ${before.launchOwner.delegates.length} delegated control plane(s) to drain`
        );
      }
      process.exitCode = 1;
    } else {
      // Under one server per machine, "this project has no server of its own" and "this project is
      // not being served" stopped being the same statement. A project that joined holds no launch
      // lease and never writes a server.lock, so every check above misses it and the honest answer
      // is the one the join path already knows how to get.
      const joined = await joinRunningFrizz();
      if (joined) {
        console.log(`running: http://127.0.0.1:${joined.port}${joined.slug ? `/project/${joined.slug}` : "/"}`);
        if (joined.slug) {
          console.log(`workspace: ${workspace.root}`);
          console.log(`served by the frizz running on this machine, which this project did not start`);
        }
      } else console.log(`stopped: ${workspace.root}`);
    }
    process.exit();
  }
  if (before.health && before.port) {
    await openOrPrint(before.port, true, slugPath());
    process.exit(0);
  }
  {
    const joined = await joinRunningFrizz();
    if (joined) {
      // slugPath(), not the joined slug: the slug names the project this launch is HOSTED on, which
      // is only the project to open when the intent is `open`. A `grid`/`offer` launch joins a server
      // hosted on some other project and must still land on the grid — hard-coding the host's board here
      // is what made `frizz-dev` in an unadopted directory open somebody else's board outright.
      await openOrPrint(joined.port, true, slugPath());
      process.exit(0);
    }
    await warnAboutStartingASecondFrizz();
  }
  if (before.owner && !readProjectLaunchOwner(workspace.stateDir)) {
    const owner = before.owner;
    // Upgrade compatibility: an old supervisor has atomic-ish status but predates tokenized ownership.
    // Never start over it; allow its current child handoff to finish, then fail closed if still unhealthy.
    try {
      await waitForWorkspace(owner.port, expectedHealth, 5_000);
      before = await existingHealth();
    } catch {}
    if (before.health && before.port) {
      await openOrPrint(before.port, true, slugPath());
      process.exit(0);
    }
    throw new Error(
      `supervisor pid ${
        owner.pid
      } is alive but its control plane is unhealthy (${
        owner.state ?? "unknown"
      }: ${
        owner.message ?? "no detail"
      }); fix the source or run frizz-dev stop`
    );
  }

  const projectClaim = await claimProjectLaunch();
  if ("reusePort" in projectClaim) {
    await openOrPrint(projectClaim.reusePort, true, slugPath());
    process.exit(0);
  }
  const launchOwner = projectClaim;
  const target = workspaceLaunchTarget(workspace);
  // Another Frizz under this home already has this project open as one of its many — the installed
  // one, whose dev port this launch does not probe. Its server would refuse to boot on it anyway; say
  // so now, naming that server, rather than after a build and a boot. Checked once the launch lease is
  // ours: a frizz-dev of this project that is still starting has had its chance to be reused above.
  const servedBy = servingRecordElsewhere(workspace.stateDir, target.projectId);
  if (servedBy !== undefined) {
    launchOwner.release();
    throw new ProjectServedElsewhereError(workspace.name, servedBy);
  }
  // This preparation is local to the project. Keep it outside the machine-global port/start lock
  // so independent repositories can perform cold source/artifact work concurrently.
  let pinnedArtifact: Awaited<ReturnType<typeof ensureStableFrizzArtifact>> | undefined;
  let release: (() => void) | undefined;
  let portReservation: (() => void) | undefined;
  try {
    const sequenced = await prepareBeforeGlobalLaunchLock(
      () => {
        logger.info("launcher", "checking launch prerequisites");
        assertLaunchPrerequisites();
        // The verified digest is passed to the foreground supervisor generation so a source mutation
        // after this point cannot alter its first child.
        return options.dev
          ? undefined
          : restartArtifact ?? prepareArtifact();
      },
      () => {
        readout?.begin("server", "waiting for the machine-wide startup lock");
        logger.info("launcher", "waiting for the machine-wide startup lock");
        // This lock protects only machine-shared port allocation and initial supervisor startup.
        // Artifact publication handles same-digest winners independently of this critical section.
        return acquireGlobalLaunchLock(
          undefined,
          FIRST_ARTIFACT_LAUNCH_LOCK_TIMEOUT_MS
        );
      }
    );
    pinnedArtifact = sequenced.prepared;
    release = sequenced.release;
  } catch (error) {
    launchOwner.release();
    throw error;
  }
  try {
    // Another invocation may have completed while this one waited for the allocator lock.
    const after = await existingHealth();
    if (after.health && after.port) {
      await openOrPrint(after.port, true, slugPath());
      release();
      release = undefined;
      launchOwner.release();
      process.exit(0);
    }
    if (after.owner)
      throw new Error(
        `supervisor pid ${after.owner.pid} became unhealthy during launch; run frizz-dev status`
      );

    const allocation = await allocatePort(
      options.port,
      readPreferredPort(workspace.stateDir),
      { host: LOOPBACK_BIND_HOST, base: DEFAULT_DEV_PORT, keep: restartedPort }
    );
    const port = allocation.port;
    portReservation = allocation.release;
    const ownedHealth = expectedOwnerHealth(
      target,
      readProjectLaunchOwner(workspace.stateDir)
    );
    readout?.begin("server", `starting on port ${port}`);
    logger.info("launcher", `starting the control plane on port ${port}`);
    // The checkout that did not build can also break the supervisor this launcher imports from it
    // (dev-supervisor.ts and its imports), so the last build supervises itself with its own launcher,
    // the handoff Update & Restart makes. Without execve (Windows) it runs in process, as before.
    if (servingLastBuild && pinnedArtifact && typeof process.execve === "function") {
      release();
      release = undefined;
      // The reservation is NOT released: execve keeps this pid, so it holds the port until the successor
      // listens, and the successor lets it go then (FRIZZ_FALLBACK_LAUNCH, below in runSupervisor).
      execArtifactSupervisor(pinnedArtifact, port, target, launchOwner.token, {
        ...supervisorEnvironment(target, launchOwner.token),
        FRIZZ_FALLBACK_LAUNCH: "1",
      });
    }
    const running = runSupervisor(port, launchOwner.token, pinnedArtifact?.digest);
    // Allocation is the only machine-shared step, so the machine-global lock ends HERE — the port
    // reservation above, not this lock, is what keeps `port` ours until the child listens on it.
    // Holding the lock across the health wait below is what made three repositories launched in quick
    // succession fail: that wait is progress-tracked, so one cold boot can legitimately hold on for
    // minutes (up to LAUNCH_HARD_TIMEOUT_MS) while every other repository's launcher gives up on the
    // lock after its own much shorter budget.
    release();
    release = undefined;
    // The forked control-plane child no longer writes to this TTY (its records go to the run log, and
    // to the terminal only under --debug), so the readout keeps repainting through the health wait
    // instead of standing down the moment the child starts talking.
    readout?.detail("server", "waiting for health");
    // Progress-tracked (see waitForWorkspace): the flat deadline made a slow-but-healthy boot — a big
    // board, or a busy machine — indistinguishable from a wedge. `running` still wins the race the
    // moment the in-process supervisor itself fails, so a real failure is reported immediately.
    await Promise.race([
      waitForWorkspace(port, ownedHealth, undefined, { stateDir: workspace.stateDir }),
      running,
    ]);
    // The child is listening now, so the port defends itself and the reservation has done its job. It
    // must NOT span the foreground server lifetime, or a stopped-but-unreleased claim would push the
    // next launch of this repository off its remembered port.
    portReservation();
    portReservation = undefined;
    // Settle the server step BEFORE handing off to the browser. Leaving it to `ready()` meant the
    // browser row showed a ✓ while the server row above it was still spinning — a later step
    // finishing before an earlier one, which reads as the display being wrong.
    readout?.settle("server", "done", `port ${port}`);
    // A COLD launch lands on this project's board too. This call passed no path from before boards had
    // slugs at all, so `/` — the project grid — was where the one command that definitely knows which
    // project you meant dropped you, every time it was the first to start the server.
    await openOrPrint(port, false, slugPath());
    // The normal launcher intentionally remains attached. Its SIGINT/SIGTERM handler is installed
    // by runSupervisor and stops only this workspace's UI control plane.
    await running;
  } finally {
    release?.();
    portReservation?.();
    launchOwner.release();
  }
} catch (error) {
  logger.error(
    "launcher",
    `startup failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`
  );
  if (readout) {
    const where = readout.activeStep();
    readout.fail(
      `${where ? `${where.label.toLowerCase()}: ` : ""}${
        error instanceof Error ? error.message : String(error)
      }`,
      logger.file ?? undefined
    );
    process.exit(1);
  }
  fail(error);
}
