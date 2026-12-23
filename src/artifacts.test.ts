import assert from "node:assert/strict";
import { execFileSync, spawnSync, spawn as spawnChild } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createServer } from "node:net";
import { test } from "node:test";
import {
  buildFrizzArtifact,
  captureFrizzSourceSnapshot,
  assertArtifactHostCompatible,
  currentArtifactHost,
  ensureStableFrizzArtifact,
  findReusableFrizzArtifact,
  promoteCurrentSourceArtifact,
  promoteFrizzArtifact,
  publishFrizzArtifactStaging,
  readFrizzArtifact,
  readStableArtifact,
  relevantSourceFingerprint,
} from "./artifacts.ts";
// The closure list is IMPORTED, never re-typed: three fixtures each carried their own hand-copy, which
// is precisely the drift worker-plugin-closure.ts warns about — they agreed only between the first edit
// and the last.
import { WORKER_PLUGIN_REQUIRED_FILES } from "./worker-plugin-closure.ts";
import {
  acquireProjectLaunchOwner,
  projectLaunchEnvironment,
} from "../packages/server/src/project-launch.ts";
import {
  DETACHED_DAEMON_ENTRIES,
  detachedDaemonOutputName,
} from "../packages/server/src/detached-daemons.ts";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function fixtureDigest(manifest: Record<string, unknown>): string {
  const files = (value: unknown) => Object.fromEntries(Object.entries(value as Record<string, string>).sort(([a], [b]) => a.localeCompare(b)));
  return hash(JSON.stringify({
    source: (() => { try { return realpathSync(manifest.sourceDir as string); } catch { return resolve(manifest.sourceDir as string); } })(),
    sourceRevision: manifest.sourceRevision,
    sourceFingerprint: manifest.sourceFingerprint,
    nodeVersion: manifest.nodeVersion,
    host: manifest.host,
    webFiles: files(manifest.webFiles),
    runtimeFiles: files(manifest.runtimeFiles),
  }));
}

function legacyFixtureDigest(manifest: Record<string, unknown>): string {
  return hash(JSON.stringify({
    // `basename`, exactly as legacyArtifactDigest computes it — NOT `resolve().split("/")`, which
    // agrees on POSIX and then silently returns the WHOLE path on Windows, where `resolve` answers
    // in backslashes and the split finds no separator at all.
    source: manifest.sourceDir && basename(manifest.sourceDir as string),
    sourceRevision: manifest.sourceRevision,
    sourceFingerprint: manifest.sourceFingerprint,
    nodeVersion: manifest.nodeVersion,
    host: manifest.host,
    webFiles: manifest.webFiles,
    runtimeFiles: manifest.runtimeFiles,
  }));
}

/** Every runtime file THIS process's lists name. */
const OWN_REQUIRED_FILES: string[] = [
  ...DETACHED_DAEMON_ENTRIES.map((entry) => `src/${detachedDaemonOutputName(entry)}`),
  ...WORKER_PLUGIN_REQUIRED_FILES,
];

/**
 * `omit` leaves a file out of the tree AND of the manifest, and the digest is computed over what remains,
 * as a build without that file would produce. Nothing is tampered with. `required` is the list the
 * artifact's own source holds; without it the artifact records none, as one from an older launcher does.
 */
function fixture(root: string, content: string, omit: readonly string[] = [], required?: string[]): string {
  const digest = "0".repeat(64);
  const dir = join(root, digest);
  mkdirSync(join(dir, "web", "assets"), { recursive: true });
  mkdirSync(join(dir, "runtime", "src"), { recursive: true });
  mkdirSync(join(dir, "runtime", "cc-worker", ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "runtime", "cc-worker", "hooks"), { recursive: true });
  mkdirSync(join(dir, "runtime", "cc-worker", "bin"), { recursive: true });
  mkdirSync(join(dir, "runtime", "board"), { recursive: true });
  mkdirSync(join(dir, "runtime", "prompts"), { recursive: true });
  writeFileSync(join(dir, "web", "index.html"), content);
  writeFileSync(join(dir, "web", "assets", "app.js"), "console.log('ok')");
  writeFileSync(
    join(dir, "runtime", "src", "index.js"),
    "console.log('runtime')"
  );
  writeFileSync(
    join(dir, "runtime", "cc-worker", ".claude-plugin", "plugin.json"),
    '{"name":"frizz"}'
  );
  writeFileSync(join(dir, "runtime", "cc-worker", "hooks", "session-seed.mjs"), "seed");
  writeFileSync(join(dir, "runtime", "cc-worker", "hooks", "agent-bind.mjs"), "bind");
  mkdirSync(join(dir, "runtime", "cc-worker", "scripts", "frizz"), { recursive: true });
  writeFileSync(join(dir, "runtime", "cc-worker", "bin", "frizz"), "board");
  writeFileSync(join(dir, "runtime", "cc-worker", "bin", "frizz-update"), "update");
  mkdirSync(join(dir, "runtime", "cc-worker", "lib"), { recursive: true });
  writeFileSync(join(dir, "runtime", "cc-worker", "bin", "frizzctl"), "launcher");
  writeFileSync(join(dir, "runtime", "cc-worker", "bin", "frizzctl.mjs"), "cli");
  writeFileSync(join(dir, "runtime", "cc-worker", "lib", "frizz-tools.mjs"), "tools");
  writeFileSync(join(dir, "runtime", "board", "config.mjs"), "config");
  writeFileSync(join(dir, "runtime", "board", "agent-bindings.mjs"), "bindings");
  writeFileSync(join(dir, "runtime", "board", "index.mjs"), "index");
  writeFileSync(join(dir, "runtime", "board", "thread-update.mjs"), "update");
  const manifest = {
      version: 1,
      digest: "",
      createdAt: "2026-07-14T00:00:00.000Z",
      sourceDir: "/immutable/source",
      sourceRevision: "fixture",
      nodeVersion: process.version,
      host: currentArtifactHost(),
      webFiles: {
        "index.html": hash(content),
        "assets/app.js": hash("console.log('ok')"),
      },
      runtimeFiles: {
        "src/index.js": hash("console.log('runtime')"),
        "cc-worker/.claude-plugin/plugin.json": hash('{"name":"frizz"}'),
        "cc-worker/hooks/session-seed.mjs": hash("seed"),
        "cc-worker/hooks/agent-bind.mjs": hash("bind"),
        "cc-worker/bin/frizz": hash("board"),
        "cc-worker/bin/frizz-update": hash("update"),
        "cc-worker/bin/frizzctl": hash("launcher"),
        "cc-worker/bin/frizzctl.mjs": hash("cli"),
        "cc-worker/lib/frizz-tools.mjs": hash("tools"),
        "board/config.mjs": hash("config"),
        "board/agent-bindings.mjs": hash("bindings"),
        "board/index.mjs": hash("index"),
        "board/thread-update.mjs": hash("update"),
      } as Record<string, string>,
      ...(required ? { requiredRuntimeFiles: required } : {}),
    };
  // Whatever the lists name beyond the files typed above, so widening the list needs no edit here:
  // adding three board modules to it on 2026-11-10 failed fifteen tests in this file at once.
  for (const file of OWN_REQUIRED_FILES) {
    if (manifest.runtimeFiles[file]) continue;
    mkdirSync(dirname(join(dir, "runtime", file)), { recursive: true });
    writeFileSync(join(dir, "runtime", file), file);
    manifest.runtimeFiles[file] = hash(file);
  }
  for (const file of omit) {
    rmSync(join(dir, "runtime", file));
    delete manifest.runtimeFiles[file];
  }
  manifest.digest = fixtureDigest(manifest);
  const finalDir = join(root, manifest.digest);
  renameSync(dir, finalDir);
  writeFileSync(join(finalDir, "manifest.json"), JSON.stringify(manifest));
  return manifest.digest;
}

test("artifact host compatibility accepts the host that built it", () => {
  const host = currentArtifactHost();
  assert.doesNotThrow(() =>
    assertArtifactHostCompatible({ digest: "a".repeat(64), manifest: { host } } as any, host)
  );
});

test("artifact host compatibility fails closed for a pre-portability manifest", () => {
  assert.throws(
    () => assertArtifactHostCompatible({ digest: "a".repeat(64), manifest: {} } as any),
    /does not record host compatibility; stop Frizz and rerun frizz-dev/
  );
});

for (const field of ["platform", "arch", "nodeMajor", "nodeModules"] as const) {
  test(`artifact host compatibility rejects a ${field} mismatch before launch`, () => {
    const host = currentArtifactHost();
    const artifactHost = { ...host, [field]: `${host[field]}-other` };
    assert.throws(
      () => assertArtifactHostCompatible({ digest: "a".repeat(64), manifest: { host: artifactHost } } as any, host),
      /incompatible with this host.*stop Frizz and rerun frizz-dev/
    );
  });
}

function gitRevision(source: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: source,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function markReusableArtifact(
  root: string,
  digest: string,
  source: string
): string {
  const path = join(root, digest, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.sourceDir = source;
  manifest.sourceRevision = existsSync(join(source, ".git"))
    ? (() => {
        try {
          return gitRevision(source);
        } catch {
          return "unknown";
        }
      })()
    : "unknown";
  manifest.sourceFingerprint = relevantSourceFingerprint(source);
  manifest.digest = fixtureDigest(manifest);
  writeFileSync(path, JSON.stringify(manifest));
  if (manifest.digest !== digest) renameSync(join(root, digest), join(root, manifest.digest));
  return manifest.digest;
}

function rewriteFixtureManifest(
  root: string,
  digest: string,
  change: (manifest: any) => void
): string {
  const path = join(root, digest, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  change(manifest);
  manifest.digest = fixtureDigest(manifest);
  writeFileSync(path, JSON.stringify(manifest));
  if (manifest.digest !== digest) renameSync(join(root, digest), join(root, manifest.digest));
  return manifest.digest;
}

function sourceFixture(root: string): string {
  const source = join(root, "source");
  mkdirSync(join(source, "packages", "server", "src"), { recursive: true });
  mkdirSync(join(source, "packages", "web", "src"), { recursive: true });
  writeFileSync(
    join(source, "packages", "server", "src", "entry.ts"),
    "export const version = 1\n"
  );
  writeFileSync(join(source, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  execFileSync("git", ["init", "-q"], { cwd: source });
  execFileSync("git", ["add", "."], { cwd: source });
  execFileSync(
    "git",
    [
      "-c",
      "user.email=test@example.com",
      "-c",
      "user.name=test",
      "commit",
      "-qm",
      "initial",
    ],
    { cwd: source }
  );
  return source;
}

test("verified artifacts are selected atomically with a retained rollback digest", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-"));
  const state = join(root, "state");
  const first = fixture(root, "first");
  const second = fixture(root, "second");
  assert.equal(
    readFrizzArtifact(first, root).runtimeDir,
    join(root, first, "runtime")
  );
  assert.equal(promoteFrizzArtifact(state, first, root).current, first);
  const promoted = promoteFrizzArtifact(state, second, root);
  assert.equal(promoted.current, second);
  assert.equal(promoted.previous, first);
  assert.equal(readStableArtifact(state, root)?.digest, second);
  assert.equal(
    JSON.parse(readFileSync(join(state, "stable.json"), "utf8")).current,
    second
  );
});

test("artifact verification rejects modified web or runtime files before a stable pointer can select them", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-corrupt-"));
  const webDigest = fixture(root, "known-good");
  writeFileSync(join(root, webDigest, "web", "index.html"), "tampered");
  assert.throws(() => readFrizzArtifact(webDigest, root), /changed or missing/);
  assert.throws(
    () => promoteFrizzArtifact(join(root, "state"), webDigest, root),
    /changed or missing/
  );

  const runtimeDigest = fixture(root, "other-known-good");
  writeFileSync(
    join(root, runtimeDigest, "runtime", "src", "index.js"),
    "tampered"
  );
  assert.throws(
    () => readFrizzArtifact(runtimeDigest, root),
    /changed or missing/
  );
  assert.throws(
    () => promoteFrizzArtifact(join(root, "state"), runtimeDigest, root),
    /changed or missing/
  );
});

test("artifact verification rejects a worker closure omitted from the runtime manifest", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-worker-manifest-"));
  const digest = fixture(root, "known-good");
  const manifestPath = join(root, digest, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  delete manifest.runtimeFiles["board/index.mjs"];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => readFrizzArtifact(digest, root), /failed manifest validation/);
});

test("reuse skips a host-incompatible candidate and rebuilds it", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-host-reuse-"));
  const source = sourceFixture(root);
  let stale = fixture(root, "shared");
  stale = markReusableArtifact(root, stale, source);
  stale = rewriteFixtureManifest(root, stale, (manifest) => {
    manifest.host.arch = `${manifest.host.arch}-other`;
  });
  let builds = 0;
  const selected = await ensureStableFrizzArtifact(join(root, "state"), source, root, {
    build: () => {
      builds++;
      let fresh = fixture(root, "fresh");
      fresh = markReusableArtifact(root, fresh, source);
      return readFrizzArtifact(fresh, root);
    },
  });
  assert.equal(builds, 1);
  assert.notEqual(selected.digest, stale);
});

test("canonical checkout identity prevents same-content artifact collisions", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-source-identity-"));
  const firstSource = sourceFixture(root);
  const secondSource = join(root, "second-source");
  cpSync(firstSource, secondSource, { recursive: true });
  let first = fixture(root, "shared");
  first = markReusableArtifact(root, first, firstSource);
  let second = fixture(root, "shared");
  second = markReusableArtifact(root, second, secondSource);
  assert.notEqual(first, second);
  assert.equal(findReusableFrizzArtifact(firstSource, root)?.digest, first);
  assert.equal(findReusableFrizzArtifact(secondSource, root)?.digest, second);
});

test("manifest paths and root identity are validated before an artifact is selected", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-manifest-schema-"));
  let traversal = fixture(root, "traversal");
  traversal = rewriteFixtureManifest(root, traversal, (manifest) => {
    manifest.webFiles["../outside"] = manifest.webFiles["index.html"];
  });
  assert.throws(() => readFrizzArtifact(traversal, root), /failed manifest validation/);

  const rootTamper = fixture(root, "root-tamper");
  const path = join(root, rootTamper, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.sourceRevision = "changed-without-changing-directory";
  writeFileSync(path, JSON.stringify(manifest));
  assert.throws(() => readFrizzArtifact(rootTamper, root), /failed root digest validation/);
});

test("an EEXIST publish race re-reads the verified winner", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-publish-race-"));
  const winner = fixture(root, "winner");
  const staging = join(root, ".staging-race");
  mkdirSync(staging);
  const selected = publishFrizzArtifactStaging(staging, winner, root);
  assert.equal(selected.digest, winner);
  assert.equal(existsSync(staging), false);
});

test("a first workspace launch reuses and promotes a verified canonical-source artifact", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-first-launch-"));
  const state = join(root, "project-state");
  const source = join(root, "source");
  mkdirSync(join(source, ".git"), { recursive: true });
  let digest = fixture(root, "shared");
  digest = markReusableArtifact(root, digest, source);

  let built = false;
  const progress: string[] = [];
  const selected = await ensureStableFrizzArtifact(state, source, root, {
    onProgress: (message) => progress.push(message),
    build: () => {
      built = true;
      throw new Error("should reuse");
    },
  });
  assert.equal(selected.digest, digest);
  assert.equal(readStableArtifact(state, root)?.digest, digest);
  assert.equal(built, false);
  assert.deepEqual(progress, [
    "Checking current workspace artifact",
    "Checking verified artifact cache",
    "Reusing cached immutable artifact",
    "Promoting verified immutable artifact",
  ]);
  assert.equal(findReusableFrizzArtifact(source, root)?.digest, digest);
});

test("a same-HEAD tracked source edit does not reuse a stale artifact", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-dirty-tracked-"));
  const source = sourceFixture(root);
  let digest = fixture(root, "shared");
  digest = markReusableArtifact(root, digest, source);
  assert.equal(findReusableFrizzArtifact(source, root)?.digest, digest);
  writeFileSync(
    join(source, "packages", "server", "src", "entry.ts"),
    "export const version = 2\n"
  );
  assert.equal(findReusableFrizzArtifact(source, root), null);
});

test("a stopped workspace refreshes its stable pointer to the current source fingerprint", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-refresh-stopped-"));
  const state = join(root, "project-state");
  const source = sourceFixture(root);
  let stale = fixture(root, "stale");
  let current: string;
  stale = markReusableArtifact(root, stale, source);
  promoteFrizzArtifact(state, stale, root);

  writeFileSync(
    join(source, "packages", "server", "src", "entry.ts"),
    "export const version = 2\n"
  );
  current = fixture(root, "current");
  current = markReusableArtifact(root, current, source);

  let built = false;
  const selected = await ensureStableFrizzArtifact(state, source, root, {
    build: () => {
      built = true;
      throw new Error("the current verified artifact should be reused");
    },
  });
  assert.equal(selected.digest, current);
  assert.equal(readStableArtifact(state, root)?.digest, current);
  assert.equal(built, false);
});

test("Update & Restart promotes even when the artifact it replaces no longer verifies", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-update-unverifiable-"));
  const state = join(root, "state");
  const source = sourceFixture(root);
  const stale = fixture(root, "stale");
  promoteFrizzArtifact(state, stale, root);

  // Exactly how a live instance goes stale: source tightened WORKER_PLUGIN_REQUIRED_FILES after this
  // artifact was built, so its manifest no longer lists a now-required board closure entry. The
  // digest field and every file stay put — only validation moved — and its child keeps serving.
  const manifestPath = join(root, stale, "manifest.json");
  const staleManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  delete staleManifest.runtimeFiles["board/index.mjs"];
  writeFileSync(manifestPath, JSON.stringify(staleManifest));
  assert.equal(readStableArtifact(state, root), null);

  const built = fixture(root, "candidate");
  const { candidate, previous } = await promoteCurrentSourceArtifact(state, source, root, {
    build: () => readFrizzArtifact(built, root),
  });

  // No rollback target survives an unverifiable predecessor, but the update itself must land — it is
  // the only control that moves this instance onto an artifact the current source can verify.
  assert.equal(candidate.digest, built);
  assert.equal(previous, undefined);
  assert.equal(readStableArtifact(state, root)?.digest, built);
});

/**
 * THE DEADLOCK, from the other direction. The process that builds, promotes and re-executes during Update
 * & Restart is ALWAYS the older one, so its lists are a stale opinion about the source it is staging.
 * On 2026-08-26 the maintainer lost an update to that: `dafe4309` deleted cc-worker/bin/browser-mcp.mjs
 * together with the closure entry requiring it, in one commit, and every instance built before it refused
 * to update, naming a file the new source was right not to have. A renamed daemon is the same case.
 */
for (const dropped of ["cc-worker/hooks/agent-bind.mjs", "src/agent-host-daemon.js"]) {
  test(`an update to source that no longer lists ${dropped} publishes, promotes and starts`, async () => {
    const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-narrowed-"));
    const state = join(root, "state");
    assert.ok(OWN_REQUIRED_FILES.includes(dropped));
    const digest = fixture(root, "narrowed", [dropped], OWN_REQUIRED_FILES.filter((file) => file !== dropped));
    // Back to a staging directory, so this is the real publish path buildFrizzArtifact ends on.
    const staging = join(root, ".staging-narrowed");
    renameSync(join(root, digest), staging);

    const { candidate } = await promoteCurrentSourceArtifact(state, sourceFixture(root), root, {
      build: () => publishFrizzArtifactStaging(staging, digest, root),
    });
    assert.equal(candidate.digest, digest);
    // The read the old launcher makes last, to re-execute into the new artifact.
    assert.equal(readStableArtifact(state, root)?.digest, digest);
  });

}

// What an older launcher left behind on 2026-12-23: built from exactly this checkout, with that launcher's
// daemons and no list of its own. A restart kept reusing it, because it matched the source.
test("a build of the current source without a daemon it spawns is rebuilt, never reused", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-unrecorded-"));
  const state = join(root, "state");
  const source = sourceFixture(root);
  const broken = markReusableArtifact(root, fixture(root, "unrecorded", ["src/agent-host-daemon.js"]), source);
  promoteFrizzArtifact(state, broken, root);
  assert.equal(findReusableFrizzArtifact(source, root), null);
  const rebuilt = fixture(root, "rebuilt");
  const selected = await ensureStableFrizzArtifact(state, source, root, { build: () => readFrizzArtifact(rebuilt, root) });
  assert.equal(selected.digest, rebuilt);
});

// It is whole: its own source never listed the daemon. Refusing it would leave the board down.
test("a build from before a daemon existed can still be the last build a launch falls back to", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-older-last-build-"));
  const state = join(root, "state");
  const source = sourceFixture(root);
  const older = markReusableArtifact(root, fixture(root, "older", ["src/agent-host-daemon.js"]), source);
  promoteFrizzArtifact(state, older, root);
  writeFileSync(join(source, "packages", "server", "src", "entry.ts"), "<<<<<<< HEAD\n");
  const selected = await ensureStableFrizzArtifact(state, source, root, {
    build: () => {
      throw new Error("does not build");
    },
    onServingLastBuild: () => {},
  });
  assert.equal(selected.digest, older);
});

test("an artifact without a file its own source lists is refused, whatever this process lists", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-own-list-"));
  const digest = fixture(root, "own-list", [], [...OWN_REQUIRED_FILES, "src/later-daemon.js"]);
  assert.throws(() => readFrizzArtifact(digest, root), /failed manifest validation.*src\/later-daemon\.js/);
});

/**
 * A whole build of a source whose lists share nothing with this process's: what Update & Restart does
 * when the checkout moved. Until 2026-12-23 the daemons bundled, and the check that they landed, came
 * from the launcher, so an update that renamed a daemon shipped without it and no Claude thread started.
 */
test("a build takes every list from the source it is building, never from the launcher", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-source-lists-"));
  const source = sourceFixture(root);
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), text);
  };
  write("package.json", '{"type":"module"}');
  write("packages/server/package.json", '{"type":"module"}');
  write("node_modules/native-lib/package.json", '{"name":"native-lib","version":"1.0.0"}');
  write(
    "packages/server/src/detached-daemons.ts",
    `export const DETACHED_DAEMON_ENTRIES = ["packages/server/src/later-daemon.ts"] as const
export const detachedDaemonOutputName = (entry: string): string => entry.split("/").pop()!.replace(/\\.ts$/, ".js")\n`
  );
  write("src/worker-plugin-closure.ts", 'export const WORKER_PLUGIN_REQUIRED_FILES = ["cc-worker/later.mjs"] as const\n');
  write("src/runtime-native-externals.ts", 'export const RUNTIME_NATIVE_EXTERNALS = ["native-lib"] as const\n');
  write("cc-worker/later.mjs", "later\n");
  write("board/index.mjs", "index\n");
  /** The build's commands, standing in for the bundlers. `emit` is what the runtime bundler writes. */
  const build = (emit: (entry: string, dir: string) => void) =>
    buildFrizzArtifact(source, root, {
      runCommand: (args, snapshot) => {
        if (args[1] === "--filter") {
          mkdirSync(join(snapshot, "packages", "web", "dist"), { recursive: true });
          writeFileSync(join(snapshot, "packages", "web", "dist", "index.html"), "web");
        }
        if (args[0] !== "scripts/build-runtime.mjs") return;
        const [, output, ...entries] = args;
        writeFileSync(output!, "runtime");
        assert.deepEqual(entries, ["packages/server/src/later-daemon.ts"]);
        for (const entry of entries) emit(entry, dirname(output!));
      },
    });
  try {
    await assert.rejects(build(() => {}), /missing the detached daemon later-daemon\.js/);
    const artifact = await build((entry, dir) => writeFileSync(join(dir, detachedDaemonOutputName(entry)), "daemon"));
    assert.deepEqual(artifact.manifest.requiredRuntimeFiles, ["src/later-daemon.js", "cc-worker/later.mjs"]);
    assert.ok(existsSync(join(artifact.runtimeDir, "node_modules", "native-lib", "package.json")));
    assert.equal(findReusableFrizzArtifact(source, root)?.digest, artifact.digest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// What a launcher from before 2026-12-23 still does when it updates to this source: it names the daemons
// IT was built with. The bundler is this source's own script, so it is the half that can put that right.
test("the runtime bundler emits this source's daemons when an older launcher names only its own", () => {
  const out = mkdtempSync(join(tmpdir(), "frizz-artifacts-stale-caller-"));
  // One this source still has as a module, and one it has deleted.
  const stale = ["packages/server/src/backend/claude-agent-broker.ts", "packages/server/src/deleted-daemon.ts"];
  try {
    execFileSync("nub", ["scripts/build-runtime.mjs", join(out, "index.js"), ...stale], {
      cwd: resolve(import.meta.dirname, ".."),
      stdio: "pipe",
    });
    for (const entry of [...stale, ...DETACHED_DAEMON_ENTRIES])
      assert.ok(existsSync(join(out, detachedDaemonOutputName(entry))), `${entry} was emitted`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("capturing a snapshot never judges the checkout's worker plugin by THIS build's list", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-narrowed-capture-"));
  const source = sourceFixture(root);
  mkdirSync(join(source, "node_modules"));
  // A checkout that narrowed the closure looks EXACTLY like this to a build that has not caught up:
  // every listed file present but one. Capture used to assert here and refuse the whole update.
  for (const file of WORKER_PLUGIN_REQUIRED_FILES.slice(1)) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), "snapshot fixture\n");
  }
  const snapshot = captureFrizzSourceSnapshot(source, root);
  try {
    assert.equal(existsSync(join(snapshot.sourceDir, WORKER_PLUGIN_REQUIRED_FILES[0]!)), false);
    assert.ok(existsSync(join(snapshot.sourceDir, WORKER_PLUGIN_REQUIRED_FILES[1]!)));
  } finally {
    rmSync(snapshot.dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("Update & Restart hands back the verified artifact it replaced as the rollback target", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-update-rollback-"));
  const state = join(root, "state");
  const source = sourceFixture(root);
  const current = fixture(root, "current");
  promoteFrizzArtifact(state, current, root);

  const built = fixture(root, "candidate");
  const { candidate, previous } = await promoteCurrentSourceArtifact(state, source, root, {
    build: () => readFrizzArtifact(built, root),
  });

  assert.equal(candidate.digest, built);
  assert.equal(previous?.digest, current);
  assert.equal(readStableArtifact(state, root)?.digest, built);
});

test("a relevant untracked source file does not reuse a stale artifact", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-dirty-untracked-"));
  const source = sourceFixture(root);
  let digest = fixture(root, "shared");
  digest = markReusableArtifact(root, digest, source);
  writeFileSync(
    join(source, "packages", "server", "src", "local-untracked.ts"),
    "export const local = true\n"
  );
  assert.equal(findReusableFrizzArtifact(source, root), null);
});

test("an unchanged dirty source reuses the same verified artifact", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-dirty-reuse-"));
  const source = sourceFixture(root);
  writeFileSync(
    join(source, "packages", "server", "src", "local-untracked.ts"),
    "export const local = true\n"
  );
  let digest = fixture(root, "shared");
  digest = markReusableArtifact(root, digest, source);
  assert.equal(findReusableFrizzArtifact(source, root)?.digest, digest);
});

test("generated outputs and artifact evidence do not invalidate a reusable dirty-source artifact", () => {
  const root = mkdtempSync(
    join(tmpdir(), "frizz-artifacts-fingerprint-ignore-")
  );
  const source = sourceFixture(root);
  let digest = fixture(root, "shared");
  digest = markReusableArtifact(root, digest, source);
  const before = relevantSourceFingerprint(source);
  mkdirSync(join(source, "packages", "web", "dist"), { recursive: true });
  mkdirSync(join(source, "artifacts", "evidence"), { recursive: true });
  writeFileSync(
    join(source, "packages", "web", "dist", "generated.js"),
    "generated"
  );
  writeFileSync(
    join(source, "artifacts", "evidence", "report.json"),
    "generated"
  );
  assert.equal(relevantSourceFingerprint(source), before);
  assert.equal(findReusableFrizzArtifact(source, root)?.digest, digest);
});

test("a captured source snapshot remains usable after the checkout changes", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-snapshot-mutation-"));
  const source = sourceFixture(root);
  mkdirSync(join(source, "node_modules"));
  for (const file of WORKER_PLUGIN_REQUIRED_FILES) {
    // The worker-plugin closure lives INSIDE the source root: the workspace is the repo root now, so
    // cc-worker/ and cc/ are siblings of packages/ rather than a reach-back above the source.
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), "snapshot fixture\n");
  }
  const snapshot = captureFrizzSourceSnapshot(source, root);
  try {
    const entry = join(source, "packages", "server", "src", "entry.ts");
    writeFileSync(entry, "export const version = 2\n");
    assert.equal(readFileSync(join(snapshot.sourceDir, "packages", "server", "src", "entry.ts"), "utf8"), "export const version = 1\n");
  } finally {
    rmSync(snapshot.dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

// The checkout's root node_modules links its workspace packages (`@frizz/server -> ../../packages/server`)
// beside its libraries. When the snapshot linked that whole directory, every `@frizz/*` import from
// src/ read the checkout's live packages, so the type-check and the runtime bundle saw edits made
// after the capture. The claim is about the whole class: no link in the snapshot resolves into the
// checkout's source, only into its installed libraries.
test("no link in a captured snapshot resolves into the checkout's source", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-snapshot-links-"));
  const source = sourceFixture(root);
  for (const file of WORKER_PLUGIN_REQUIRED_FILES) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), "snapshot fixture\n");
  }
  mkdirSync(join(source, "packages", "shared"), { recursive: true });
  writeFileSync(join(source, "packages", "shared", "index.ts"), "export const shared = 1\n");
  const modules = join(source, "node_modules");
  const library = join(modules, ".store", "lib@1.0.0", "node_modules", "lib");
  mkdirSync(library, { recursive: true });
  writeFileSync(join(library, "index.js"), "export default 1\n");
  symlinkSync(".store/lib@1.0.0/node_modules/lib", join(modules, "lib"));
  mkdirSync(join(modules, "@types"));
  symlinkSync("../.store/lib@1.0.0/node_modules/lib", join(modules, "@types", "lib"));
  mkdirSync(join(modules, "@frizz"));
  symlinkSync("../../packages/server", join(modules, "@frizz", "server"));
  symlinkSync("../../packages/shared", join(modules, "@frizz", "shared"));
  mkdirSync(join(modules, ".vite"));
  mkdirSync(join(source, "packages", "server", "node_modules", "@frizz"), { recursive: true });
  symlinkSync("../../../shared", join(source, "packages", "server", "node_modules", "@frizz", "shared"));
  const snapshot = captureFrizzSourceSnapshot(source, root);
  try {
    const links: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        const stat = lstatSync(path);
        if (stat.isSymbolicLink()) links.push(path);
        else if (stat.isDirectory()) walk(path);
      }
    };
    walk(snapshot.sourceDir);
    assert.ok(links.length >= 5, `the fixture's links were found: ${links.join(", ")}`);
    // Real paths on both sides: the temp directory is itself behind a link on macOS (/var -> /private/var).
    const checkout = realpathSync(source);
    for (const link of links) {
      const target = realpathSync(link);
      const inCheckout = relative(checkout, target);
      const inSource = !inCheckout.startsWith("..") && !inCheckout.startsWith("node_modules");
      assert.ok(!inSource, `${relative(snapshot.sourceDir, link)} resolves into the checkout's source at ${target}`);
    }
    // An edit after the capture reaches neither a workspace package nor a library's resolution.
    writeFileSync(join(source, "packages", "server", "src", "entry.ts"), "export const version = 2\n");
    const through = join(snapshot.sourceDir, "node_modules", "@frizz", "server", "src", "entry.ts");
    assert.equal(readFileSync(through, "utf8"), "export const version = 1\n");
    assert.equal(readFileSync(join(snapshot.sourceDir, "node_modules", "lib", "index.js"), "utf8"), "export default 1\n");
    assert.equal(readFileSync(join(snapshot.sourceDir, "node_modules", "@types", "lib", "index.js"), "utf8"), "export default 1\n");
    assert.ok(!existsSync(join(snapshot.sourceDir, "node_modules", ".vite")), "the checkout's caches stay out");
  } finally {
    rmSync(snapshot.dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

// The artifact root lives under `~/.frizz`, which carries a `.gitignore` of `*` so the scratch tree
// stays out of any repo inited above it. Tailwind's scanner honours ancestor ignore files, so
// without a repository boundary of its own the snapshot's `.tsx` is invisible to it and the web
// build emits a stylesheet with zero utility classes — Vite exits 0 and the whole UI ships unstyled.
// Measured on Tailwind 4.3.2: 114,660 bytes of CSS at a neutral path, 28,849 under `~/.frizz`.
test("a captured source snapshot is its own scan root, so an ancestor .gitignore cannot starve the web build", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-snapshot-scan-root-"));
  // Reproduce the real ancestry: the artifact root sits inside a tree that ignores everything.
  writeFileSync(join(root, ".gitignore"), "*\n");
  const source = sourceFixture(root);
  mkdirSync(join(source, "node_modules"));
  for (const file of WORKER_PLUGIN_REQUIRED_FILES) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), "snapshot fixture\n");
  }
  const snapshot = captureFrizzSourceSnapshot(source, root);
  try {
    const marker = join(snapshot.sourceDir, ".git");
    assert.ok(existsSync(marker), "the snapshot must carry a .git marker to root the class scan");
    // Empty on purpose. A directory holding `.git` is a repository root to the scanner, but without
    // HEAD git's own discovery walks straight past it — so no build step can read a revision here.
    assert.deepEqual(readdirSync(marker), []);
    // .git is fingerprint-ignored, so the marker cannot fork the digest off the checkout's.
    assert.equal(relevantSourceFingerprint(snapshot.sourceDir), snapshot.sourceFingerprint);
  } finally {
    rmSync(snapshot.dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * Two claims, and the first is the one that keeps an instance able to update itself.
 *
 * The worker-plugin closure is asserted by a SCRIPT RUN OUT OF THE SNAPSHOT, never by this build's
 * imported list — during Update & Restart the running build is older than the checkout it is staging,
 * so its own list is a stale opinion and can only produce a false failure. When source NARROWS the
 * closure that false failure is total: on 2026-08-26 every instance built before `dafe4309` refused
 * its own update, naming a file that commit had deliberately deleted. Both arguments are the
 * snapshot, never the caller's `sourceDir` — the list and the tree have to come from one place.
 *
 * Then the typecheck, so an intermediate edit with a missing import can never become a valid
 * immutable artifact and fail later as a browser global. The two bundles run beside it since
 * 2026-11-30, so the claim is about the OUTCOME: a failed typecheck fails the build even when both
 * bundles succeeded, and leaves nothing behind.
 */
test("artifact creation checks the snapshot's own worker-plugin closure first, and a failed typecheck fails it", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-typecheck-order-"));
  const source = resolve(import.meta.dirname, "..");
  const calls: Array<{ args: string[]; source: string }> = [];
  const steps: string[] = [];

  await assert.rejects(
    () =>
      buildFrizzArtifact(source, root, {
        runCommand: (args, snapshotSource) => {
          calls.push({ args, source: snapshotSource });
          throw new Error("closure sentinel");
        },
      }),
    /closure sentinel/
  );
  assert.deepEqual(calls.map((call) => call.args[0]), ["scripts/assert-worker-plugin-closure.mjs"]);
  // The tree it is handed is the snapshot too, not the mutable checkout the caller named.
  assert.equal(calls[0]!.args[1], calls[0]!.source);

  calls.length = 0;
  await assert.rejects(
    () =>
      buildFrizzArtifact(source, root, {
        onStep: (step, state) => steps.push(`${step}:${state}`),
        runCommand: async (args, snapshotSource) => {
          calls.push({ args, source: snapshotSource });
          if (args[1] === "typecheck:artifact") throw new Error("typecheck sentinel");
        },
      }),
    /typecheck sentinel/
  );
  assert.deepEqual(calls[0]!.args, ["scripts/assert-worker-plugin-closure.mjs", calls[0]!.source]);
  // Then all three at once: the typecheck and both bundles.
  assert.deepEqual(
    calls.slice(1).map((call) => (call.args[0] === "run" ? call.args.slice(0, 2).join(" ") : call.args[0])).sort(),
    ["run --filter", "run typecheck:artifact", "scripts/build-runtime.mjs"]
  );
  for (const call of calls) {
    assert.match(call.source, /\.source-snapshot-/);
    assert.notEqual(call.source, source);
  }
  // Settled: the bundles finished, the typecheck failed, and the build never reached finalize.
  assert.deepEqual(steps.slice(0, 2), ["capture:live", "capture:done"]);
  assert.ok(steps.includes("typecheck:failed"));
  assert.ok(steps.includes("web:done") && steps.includes("runtime:done"));
  assert.ok(!steps.some((step) => step.startsWith("finalize")));
  assert.deepEqual(
    readdirSync(root).filter(
      (entry) =>
        entry.startsWith(".staging-") ||
        entry.startsWith(".source-snapshot-") ||
        /^[a-f0-9]{64}$/.test(entry)
    ),
    []
  );
  rmSync(root, { recursive: true, force: true });
});

// The build has been asynchronous since 2026-11-30, so a second one can start in the same process while
// the first still runs, and the snapshot reaper read "made by this process" as "left over".
test("a second build in the same process leaves the first build's snapshot in place", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-concurrent-"));
  const source = resolve(import.meta.dirname, "..");
  let release: () => void = () => {};
  const held = new Promise<void>((resolveHeld) => (release = resolveHeld));
  let reached: (snapshot: string) => void = () => {};
  const typechecking = new Promise<string>((resolveReached) => (reached = resolveReached));
  try {
    const first = buildFrizzArtifact(source, root, {
      runCommand: async (args, snapshotSource) => {
        if (args[1] === "typecheck:artifact") {
          reached(snapshotSource);
          await held;
        }
        if (args[1] === "--filter") throw new Error("stop the first build");
      },
    });
    const firstSnapshot = await typechecking;
    await assert.rejects(
      buildFrizzArtifact(source, root, {
        runCommand: async (args) => {
          if (args[1] === "typecheck:artifact") throw new Error("stop the second build");
        },
      }),
      /stop the second build/
    );
    assert.ok(existsSync(join(firstSnapshot, "package.json")), "the second build's capture reaped the first build's snapshot");
    release();
    await assert.rejects(first, /stop the first build/);
    assert.equal(existsSync(firstSnapshot), false, "the first build removes its own snapshot when it settles");
  } finally {
    release();
    rmSync(root, { recursive: true, force: true });
  }
});

/** Each call of one of `names` in `text` with no `await` in front of it. */
function unawaitedCalls(text: string, names: string[]): string[] {
  const found: string[] = [];
  for (const name of names)
    for (const match of text.matchAll(new RegExp(`(\\bawait\\s+)?\\b${name}\\s*\\(`, "g")))
      if (!match[1] && !/function\s+$/.test(text.slice(0, match.index))) found.push(name);
  return found;
}

// buildFrizzArtifact, ensureStableFrizzArtifact and promoteCurrentSourceArtifact turned async on
// 2026-11-30. tsc checked every TypeScript caller, but eight scripts/verify-*.mjs harnesses are plain
// JavaScript nothing type-checks, and each went on reading `.runtimeDir` off a Promise. This reads the
// async exports off the module itself, so one that turns async later is covered without an edit here.
test("every script that calls an async export of the artifact module awaits it", async () => {
  const artifacts: Record<string, unknown> = await import("./artifacts.ts");
  const asyncExports = Object.entries(artifacts)
    .filter(([, value]) => typeof value === "function" && value.constructor.name === "AsyncFunction")
    .map(([name]) => name);
  assert.ok(asyncExports.includes("buildFrizzArtifact"), "the async exports are read off the module");
  // The control: the matcher does flag the shape that broke.
  assert.deepEqual(unawaitedCalls("const a = buildFrizzArtifact(x)\nconst b = await buildFrizzArtifact(x)", asyncExports), ["buildFrizzArtifact"]);
  const scripts = resolve(import.meta.dirname, "..", "scripts");
  const offenders: string[] = [];
  const callers: string[] = [];
  for (const entry of readdirSync(scripts, { recursive: true, encoding: "utf8" })) {
    if (!/\.(mjs|js|ts|mts)$/.test(entry) || entry.includes("node_modules")) continue;
    const text = readFileSync(join(scripts, entry), "utf8");
    if (!text.includes("src/artifacts.ts")) continue;
    callers.push(entry);
    for (const name of unawaitedCalls(text, asyncExports)) offenders.push(`scripts/${entry}: ${name}`);
  }
  assert.ok(callers.length > 0, "the scan finds the scripts that import the artifact module");
  assert.deepEqual(offenders, []);
});

// The artifact build runs `typecheck:artifact`. It is spelled out beside `typecheck` rather than derived
// from it, so a package added to one list and not the other would leave an artifact unchecked.
test("the artifact's typecheck is the workspace's, less the web package's test files", () => {
  const { scripts } = JSON.parse(readFileSync(resolve(import.meta.dirname, "..", "package.json"), "utf8"));
  assert.equal(scripts.typecheck, `${scripts["typecheck:artifact"]} packages/web/tsconfig.test.json`);
});

// ONE COMPILER TYPE-CHECKS, AND NAMES ITSELF (2026-12-01). The root installs TypeScript twice: 7 as
// `typescript7`, which checks, and 5.x as `typescript`, whose JS API two guard tests import. Both ship a
// `tsc` bin, and which one `node_modules/.bin/tsc` is depends on the installer: 7 under pnpm, 5.9 under
// nub. So no script runs a bare `tsc`, or 5.x's, and a check run by hand reads the same as CI's.
test("every script that type-checks runs the root's TypeScript 7 by path", () => {
  const root = resolve(import.meta.dirname, "..");
  const manifests = ["package.json", ...readdirSync(join(root, "packages")).map((name) => join("packages", name, "package.json"))];
  const checks: string[] = [];
  const offenders: string[] = [];
  for (const manifest of manifests) {
    if (!existsSync(join(root, manifest))) continue;
    const { scripts = {} } = JSON.parse(readFileSync(join(root, manifest), "utf8")) as { scripts?: Record<string, string> };
    for (const [name, script] of Object.entries(scripts)) {
      if (!/\btsc\b/.test(script)) continue;
      checks.push(`${manifest} ${name}`);
      const compiler = /^node (?:\.\.\/)*node_modules\/typescript7\/bin\/tsc /;
      if (!compiler.test(script) || /\btsc\b/.test(script.replace(compiler, ""))) offenders.push(`${manifest} ${name}: ${script}`);
    }
  }
  assert.ok(checks.includes("package.json typecheck"), "the scan finds the root's typecheck");
  assert.deepEqual(offenders, []);
});

// Every check is cold. tsconfig.base.json says why: TypeScript 7.0.2's incremental builder kept a type
// error and then a phantom one across edits to a global declaration (microsoft/typescript-go#4664).
test("no tsconfig in the workspace turns on the incremental builder", () => {
  const root = resolve(import.meta.dirname, "..");
  const configs = [
    ...readdirSync(root).filter((name) => /^tsconfig.*\.json$/.test(name)),
    "cc-worker/tsconfig.json",
    ...readdirSync(join(root, "packages")).flatMap((name) =>
      existsSync(join(root, "packages", name)) && statSync(join(root, "packages", name)).isDirectory()
        ? readdirSync(join(root, "packages", name)).filter((file) => /^tsconfig.*\.json$/.test(file)).map((file) => join("packages", name, file))
        : []
    ),
  ];
  assert.ok(configs.includes("tsconfig.base.json"), "the scan finds the base config");
  const offenders = configs.filter((config) => /"(?:incremental|composite)"\s*:\s*true/.test(readFileSync(join(root, config), "utf8")));
  assert.deepEqual(offenders, []);
});

async function availableLoopbackPort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const listener = createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close((error) =>
        error
          ? reject(error)
          : resolvePort(typeof address === "object" && address ? address.port : 0)
      );
    });
  });
}

// An absolute path is not an ESM specifier on Windows. `import "C:\\…"` is read as the scheme `c:`
// and the loader refuses it with ERR_UNSUPPORTED_ESM_URL_SCHEME; a `file://` URL is the only spelling
// that works there, and it works on POSIX too, so there is one form rather than a branch.
function moduleSpecifier(path: string): string {
  return pathToFileURL(path).href;
}

async function waitForArtifactHealth(
  port: number,
  child: ReturnType<typeof spawnChild>,
  projectId: string,
  output: () => string
): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`bundled runtime exited before serving /health:\n${output()}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/_frizz/health`);
      const health = (await response.json()) as {
        ok?: unknown;
        projectId?: unknown;
      };
      if (response.ok && health.ok === true && health.projectId === projectId)
        return;
    } catch {
      // The disposable child is still loading its control plane.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(
    `bundled runtime did not serve its WebSocket-capable control plane:\n${output()}`
  );
}

async function stopArtifactChild(
  child: ReturnType<typeof spawnChild>
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  // Cleared once the child has gone: left armed, the losing side of this race kept the file's own
  // process alive for fifteen seconds after its last test.
  let gaveUp: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      new Promise<void>((resolveExit) => child.once("exit", () => resolveExit())),
      new Promise<void>((_, reject) => {
        gaveUp = setTimeout(
          () => reject(new Error("bundled runtime did not exit after SIGTERM")),
          15_000
        );
      }),
    ]);
  } finally {
    clearTimeout(gaveUp);
  }
}

test("a real Nub/esbuild artifact boots its WebSocket-capable server and loads its immutable native cell", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-real-bundle-"));
  const source = resolve(import.meta.dirname, "..");
  let child: ReturnType<typeof spawnChild> | undefined;
  let releaseOwner: (() => boolean) | undefined;
  try {
    const artifact = await buildFrizzArtifact(source, root);
    assert.match(
      execFileSync(process.execPath, [join(artifact.runtimeDir, "src", "index.js"), "--help"], { encoding: "utf8" }),
      /Frizz source launcher/
    );
    assert.ok(artifact.manifest.dependencyCell, "runtime binds an immutable dependency cell");
    const modules = join(artifact.runtimeDir, "node_modules");
    assert.equal(resolve(dirname(modules), readlinkSync(modules)), join(root, "cells", artifact.manifest.dependencyCell!, "node_modules"));
    // Detached entries are spawned as their OWN node process, so reachability through the bundle is
    // not enough — node must be able to LOAD each one from the artifact. Run with no config env, each
    // must reach ITS OWN guard and refuse; MODULE_NOT_FOUND means it was never emitted, which is
    // precisely what silently killed every Codex turn on 2026-07-23.
    //
    // The guards differ (the daemons want their FRIZZ_* config, dev-bootstrap wants a live project
    // launch owner), so assert the SHAPE rather than one message: it must fail from inside the emitted
    // file itself. A wrong-but-plausible message would otherwise pass a laxer check.
    for (const entry of DETACHED_DAEMON_ENTRIES) {
      const name = detachedDaemonOutputName(entry);
      const emitted = join(artifact.runtimeDir, "src", name);
      assert.ok(existsSync(emitted), `artifact ships ${name} beside index.js`);
      const started = spawnSync(process.execPath, [emitted], { encoding: "utf8" });
      assert.doesNotMatch(started.stderr, /Cannot find module|ERR_MODULE_NOT_FOUND/, `${name} is loadable from the artifact`);
      assert.notEqual(started.status, 0, `${name} refuses to run without its configuration`);
      assert.match(started.stderr, new RegExp(`${name}:\\d+`), `${name} threw from inside itself, i.e. node really executed it`);
    }
    const projectId = randomUUID();
    const canonicalRoot = realpathSync(root);
    const target = {
      projectId,
      projectDir: canonicalRoot,
      stateDir: join(canonicalRoot, "server-state"),
    };
    const owner = acquireProjectLaunchOwner(target, "launcher");
    releaseOwner = owner.release;
    const port = await availableLoopbackPort();
    let output = "";
    child = spawnChild(process.execPath, [join(artifact.runtimeDir, "src", "index.js")], {
      cwd: root,
      env: projectLaunchEnvironment(
        {
          ...process.env,
          HOME: join(root, "home"),
          FRIZZ_DEV_CHILD: "1",
          FRIZZ_DEV_PORT: String(port),
          FRIZZ_STABLE_ARTIFACT: artifact.digest,
          FRIZZ_STABLE_WEB_DIST: artifact.webDir,
          FRIZZ_SCRIPTS_DIR: join(artifact.runtimeDir, "board"),
          FRIZZ_WORKER_PLUGIN_DIR: join(artifact.runtimeDir, "cc-worker"),
        },
        target,
        owner.token
      ),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk;
    });
    await waitForArtifactHealth(port, child, projectId, () => output);
    const nativeSmoke = `
      // SQLite comes from the RUNTIME now, not from a staged native cell: the database moved to
      // node:sqlite precisely so no prebuild has to be copied into the artifact and matched to the
      // host's Node-API version. It is still smoked here, because "the artifact can open a database"
      // is the property this test is for — only the thing that provides it changed.
      import { DatabaseSync } from "node:sqlite";
      import watcher from ${JSON.stringify(moduleSpecifier(join(artifact.runtimeDir, "node_modules", "@parcel", "watcher", "index.js")))};
      import { mkdtempSync, rmSync } from "node:fs";
      import { tmpdir } from "node:os";
      import { join } from "node:path";
      const db = new DatabaseSync(":memory:"); db.exec("create table t(x); insert into t values (1)"); if (db.prepare("select x from t").get().x !== 1) throw new Error("sqlite"); db.close();
      const dir = mkdtempSync(join(tmpdir(), "frizz-watch-")); const sub = await watcher.subscribe(dir, () => {}); await sub.unsubscribe(); rmSync(dir, { recursive: true, force: true });
      // EXIT EXPLICITLY. On Windows node-pty used to leave live handles behind (4 of them, measured on
      // Windows Server 2022 / node 26.7.0), so the script never returned to the shell on its own and
      // wedged the suite; the pty is gone, and the explicit exit stays so no native handle can do that
      // again. The script's job is "the artifact can LOAD and USE these natives", not "node exits cleanly".
      process.exit(0);
    `;
    // Timed, because a hang here is not a hang worth waiting out: without this the run above stalled
    // the suite indefinitely instead of reporting a failure anyone could read.
    execFileSync(process.execPath, ["--input-type=module", "-e", nativeSmoke], { encoding: "utf8", timeout: 60_000 });
  } finally {
    if (child) await stopArtifactChild(child);
    releaseOwner?.();
    // The just-stopped server may still be flushing files under `root` when we remove it (a detached
    // helper, a late fs handle), so a bare rmSync throws ENOTEMPTY under load and fails a test whose
    // assertions already passed. maxRetries is node's native backoff for exactly EBUSY/ENOTEMPTY/EPERM.
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test("an older verified manifest without a source fingerprint fails closed for new workspace reuse", () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-old-manifest-"));
  const source = sourceFixture(root);
  const digest = fixture(root, "shared");
  const path = join(root, digest, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const legacy = legacyFixtureDigest(manifest);
  manifest.digest = legacy;
  writeFileSync(path, JSON.stringify(manifest));
  renameSync(join(root, digest), join(root, legacy));
  assert.equal(readFrizzArtifact(legacy, root).digest, legacy);
  assert.equal(findReusableFrizzArtifact(source, root), null);
});

test("a zero-artifact first launch builds then promotes only a complete verified candidate", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-zero-launch-"));
  const state = join(root, "project-state");
  const source = join(root, "source");
  mkdirSync(source);
  let digest = "";
  let builds = 0;
  const progress: string[] = [];
  const selected = await ensureStableFrizzArtifact(state, source, root, {
    onProgress: (message) => progress.push(message),
    build: () => {
      builds++;
      digest = fixture(root, "built");
      return readFrizzArtifact(digest, root);
    },
  });
  assert.equal(builds, 1);
  assert.deepEqual(progress, [
    "Checking current workspace artifact",
    "Checking verified artifact cache",
    "No matching artifact found; building immutable artifact",
    "Promoting verified immutable artifact",
  ]);
  assert.equal(selected.digest, digest);
  assert.equal(readStableArtifact(state, root)?.digest, digest);
});

test("a stale source pointer reports an actual immutable rebuild before promotion", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-stale-progress-"));
  const state = join(root, "project-state");
  const source = sourceFixture(root);
  let stale = fixture(root, "stale");
  let rebuilt = "";
  stale = markReusableArtifact(root, stale, source);
  promoteFrizzArtifact(state, stale, root);
  writeFileSync(join(source, "packages", "server", "src", "entry.ts"), "export const version = 2\n");
  const progress: string[] = [];
  const selected = await ensureStableFrizzArtifact(state, source, root, {
    onProgress: (message) => progress.push(message),
    build: () => {
      rebuilt = fixture(root, "rebuilt");
      rebuilt = markReusableArtifact(root, rebuilt, source);
      return readFrizzArtifact(rebuilt, root);
    },
  });
  assert.equal(selected.digest, rebuilt);
  assert.deepEqual(progress, [
    "Checking current workspace artifact",
    "Checking verified artifact cache",
    "No matching artifact found; building immutable artifact",
    "Promoting verified immutable artifact",
  ]);
});

test("a launch nobody watches starts the last build when the current source does not build", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-last-build-"));
  const state = join(root, "project-state");
  const source = sourceFixture(root);
  const last = markReusableArtifact(root, fixture(root, "last"), source);
  promoteFrizzArtifact(state, last, root);
  writeFileSync(join(source, "packages", "server", "src", "entry.ts"), "<<<<<<< HEAD\n");
  const build = () => {
    throw new Error("build failed");
  };

  // Someone at a terminal still gets the failure.
  await assert.rejects(() => ensureStableFrizzArtifact(state, source, root, { build }), /build failed/);

  const served: string[] = [];
  const onServingLastBuild = (error: unknown, artifact: { digest: string }) =>
    served.push(`${(error as Error).message}: ${artifact.digest}`);
  const selected = await ensureStableFrizzArtifact(state, source, root, { build, onServingLastBuild });
  assert.equal(selected.digest, last);
  assert.deepEqual(served, [`build failed: ${last}`]);
  assert.equal(readStableArtifact(state, root)?.digest, last);

  // With nothing that ever ran here, there is nothing to start.
  await assert.rejects(
    () => ensureStableFrizzArtifact(join(root, "fresh"), source, root, { build, onServingLastBuild }),
    /build failed/
  );
});

test("a failed first-launch build never writes a partial candidate to workspace selection", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-artifacts-build-rollback-"));
  const state = join(root, "project-state");
  const source = join(root, "source");
  mkdirSync(source);
  await assert.rejects(
    () =>
      ensureStableFrizzArtifact(state, source, root, {
        build: () => {
          throw new Error("build failed");
        },
      }),
    /build failed/
  );
  assert.equal(readStableArtifact(state, root), null);
  assert.equal(existsSync(join(state, "stable.json")), false);
});
