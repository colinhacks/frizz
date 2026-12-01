import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { relevantSourceFingerprint, relevantSourceFingerprintAsync } from "./artifacts.ts";
import {
  createSourceUpdateProbe,
  observeSource,
  sourceBuildLabel,
  statusHasConflicts,
  statusTouchesFingerprint,
  type BuiltSource,
  type SourceObservation,
} from "./source-update.ts";

function sourceFixture(): string {
  const source = mkdtempSync(join(tmpdir(), "frizz-source-update-"));
  mkdirSync(join(source, "src", "nested"), { recursive: true });
  mkdirSync(join(source, "packages", "web", "dist"), { recursive: true });
  mkdirSync(join(source, "plans"), { recursive: true });
  writeFileSync(join(source, "package.json"), "{}\n");
  writeFileSync(join(source, "src", "index.ts"), "export {}\n");
  writeFileSync(join(source, "src", "nested", "b.ts"), "b\n");
  writeFileSync(join(source, "src", "nested", "a.ts"), "a\n");
  writeFileSync(join(source, "packages", "web", "dist", "out.js"), "generated\n");
  writeFileSync(join(source, "plans", "notes.md"), "not source\n");
  symlinkSync("index.ts", join(source, "src", "link.ts"));
  return source;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

test("the async fingerprint is the synchronous one, or every reading would offer an update", async () => {
  const source = sourceFixture();
  try {
    assert.equal(await relevantSourceFingerprintAsync(source), relevantSourceFingerprint(source));
    writeFileSync(join(source, "src", "nested", "a.ts"), "edited\n");
    assert.equal(await relevantSourceFingerprintAsync(source), relevantSourceFingerprint(source));
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
  // And over this checkout, whose closure is the one that matters.
  const repo = resolve(import.meta.dirname, "..");
  assert.equal(await relevantSourceFingerprintAsync(repo), relevantSourceFingerprint(repo));
});

test("observeSource names the commit and whether fingerprinted inputs are uncommitted", async () => {
  const source = sourceFixture();
  try {
    mkdirSync(join(source, "packages", "relay"));
    writeFileSync(join(source, "packages", "relay", "index.ts"), "export {}\n");
    writeFileSync(join(source, ".gitignore"), ".wrangler/\n");
    git(source, "init", "-q");
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "init");
    const head = git(source, "rev-parse", "HEAD");
    const clean = await observeSource(source);
    assert.deepEqual(clean, { revision: head, fingerprint: relevantSourceFingerprint(source), dirty: false });
    // Outside the closure: neither the fingerprint nor the dirty mark moves.
    writeFileSync(join(source, "plans", "notes.md"), "edited\n");
    assert.deepEqual(await observeSource(source), clean);
    // Build scratch inside it (here wrangler's) moves neither.
    mkdirSync(join(source, "packages", "relay", ".wrangler", "tmp"), { recursive: true });
    writeFileSync(join(source, "packages", "relay", ".wrangler", "tmp", "bundle.js"), "scratch\n");
    assert.deepEqual(await observeSource(source), clean);
    writeFileSync(join(source, "src", "index.ts"), "export const edited = 1\n");
    const dirty = await observeSource(source);
    assert.equal(dirty.revision, head);
    assert.equal(dirty.dirty, true);
    assert.notEqual(dirty.fingerprint, clean.fingerprint);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test("sourceBuildLabel shortens a commit and marks uncommitted edits", () => {
  assert.equal(sourceBuildLabel("3cab2d7e0123456789abcdef0123456789abcdef"), "3cab2d7");
  assert.equal(sourceBuildLabel("3cab2d7e0123456789abcdef0123456789abcdef", true), "3cab2d7-dirty");
  assert.equal(sourceBuildLabel("unknown"), "unknown");
});

function probeHarness(running: { revision: string; fingerprint?: string }) {
  let clock = 0;
  let next: SourceObservation = { revision: "a".repeat(40), fingerprint: "f1", dirty: false };
  let reads = 0;
  const probe = createSourceUpdateProbe({
    running: () => running,
    observe: async () => {
      reads++;
      return next;
    },
    maxAgeMs: 1000,
    now: () => clock,
  });
  return {
    probe,
    set: (observation: SourceObservation) => { next = observation; },
    tick: (ms: number) => { clock += ms; },
    reads: () => reads,
    running,
  };
}

test("an update is offered only once the checkout moves past the running build", async () => {
  const h = probeHarness({ revision: "a".repeat(40), fingerprint: "f1" });
  await h.probe.refresh();
  assert.equal(h.probe.updateAvailable(), false);
  assert.equal(h.probe.version(), "aaaaaaa");
  assert.equal(h.probe.updateVersion(), undefined);

  // A commit: the board names both builds.
  h.set({ revision: "b".repeat(40), fingerprint: "f2", dirty: false });
  await h.probe.refresh();
  assert.equal(h.probe.updateAvailable(), true);
  assert.equal(h.probe.updateVersion(), "bbbbbbb");

  // Uncommitted edits on top of it.
  h.set({ revision: "b".repeat(40), fingerprint: "f3", dirty: true });
  await h.probe.refresh();
  assert.equal(h.probe.updateVersion(), "bbbbbbb-dirty");

  // The edits reverted: nothing to do again.
  h.set({ revision: "a".repeat(40), fingerprint: "f1", dirty: false });
  await h.probe.refresh();
  assert.equal(h.probe.updateAvailable(), false);
});

test("the running build carries -dirty once a reading has seen its source", async () => {
  const h = probeHarness({ revision: "a".repeat(40), fingerprint: "f9" });
  h.set({ revision: "b".repeat(40), fingerprint: "f1", dirty: false });
  await h.probe.refresh();
  assert.equal(h.probe.version(), "aaaaaaa", "unseen source names the commit alone");
  h.set({ revision: "a".repeat(40), fingerprint: "f9", dirty: true });
  await h.probe.refresh();
  assert.equal(h.probe.version(), "aaaaaaa-dirty");
  assert.equal(h.probe.updateAvailable(), false);
});

test("a status read answers from the last reading and refreshes only once it is stale", async () => {
  const h = probeHarness({ revision: "a".repeat(40), fingerprint: "f1" });
  await h.probe.refresh();
  const before = h.reads();
  h.probe.updateAvailable();
  h.probe.updateAvailable();
  assert.equal(h.reads(), before, "a fresh reading is reused");
  h.tick(1000);
  h.set({ revision: "b".repeat(40), fingerprint: "f2", dirty: false });
  assert.equal(h.probe.updateAvailable(), false, "the stale answer is returned while the new reading runs");
  h.probe.updateAvailable();
  h.probe.version();
  assert.equal(h.reads(), before + 1, "status reads during a reading coalesce into it");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.probe.updateAvailable(), true);
});

test("a click's reading starts after the click, never on one already running", async () => {
  let release!: () => void;
  let reads = 0;
  let tree = "f1";
  const probe = createSourceUpdateProbe({
    running: () => ({ revision: "a".repeat(40), fingerprint: "f1" }),
    observe: async () => {
      reads++;
      const seen = tree;
      if (reads === 1) await new Promise<void>((resolve) => { release = resolve; });
      return { revision: "a".repeat(40), fingerprint: seen, dirty: seen !== "f1" };
    },
  });
  // The first reading saw the tree before the edit and is still running when the click lands.
  tree = "f2";
  const click = probe.refresh();
  release();
  await click;
  assert.equal(reads, 2);
  assert.equal(probe.updateAvailable(), true, "the edit made before the click is seen");
});

test("while an update is offered, the board never reads the same name on both sides", async () => {
  const commits = ["a".repeat(40), "b".repeat(40)];
  const runningBuilds: BuiltSource[] = [
    ...commits.flatMap((revision) => ["f1", "f2"].map((fingerprint) => ({ revision, fingerprint }))),
    { revision: commits[0] },
  ];
  let cases = 0;
  for (const running of runningBuilds)
    for (const seenRunning of [undefined, false, true])
      for (const revision of commits)
        for (const fingerprint of ["f1", "f2", "f3"])
          for (const dirty of [false, true]) {
            const h = probeHarness(running);
            // What the probe has seen of the running build's own tree, if anything.
            if (seenRunning !== undefined && running.fingerprint) {
              h.set({ revision: running.revision, fingerprint: running.fingerprint, dirty: seenRunning });
              await h.probe.refresh();
            }
            h.set({ revision, fingerprint, dirty });
            await h.probe.refresh();
            if (!h.probe.updateAvailable()) continue;
            cases++;
            const pair = `${h.probe.version()} → ${h.probe.updateVersion()}`;
            assert.ok(h.probe.version() && h.probe.updateVersion(), pair);
            assert.notEqual(h.probe.version(), h.probe.updateVersion(), pair);
          }
  assert.ok(cases > 50, `${cases} offered cases`);
});

test("two rounds of edits on one commit, and a build whose tree was never read, are told apart by the tree", async () => {
  const h = probeHarness({ revision: "a".repeat(40), fingerprint: "1111111aaaa" });
  h.set({ revision: "a".repeat(40), fingerprint: "1111111aaaa", dirty: true });
  await h.probe.refresh();
  h.set({ revision: "a".repeat(40), fingerprint: "2222222bbbb", dirty: true });
  await h.probe.refresh();
  assert.equal(h.probe.version(), "aaaaaaa+1111");
  assert.equal(h.probe.updateVersion(), "aaaaaaa+2222");

  // Built from edits made before the first reading, then reverted: both read as the commit alone.
  const unread = probeHarness({ revision: "a".repeat(40), fingerprint: "1111111aaaa" });
  unread.set({ revision: "a".repeat(40), fingerprint: "3333333cccc", dirty: false });
  await unread.probe.refresh();
  assert.equal(unread.probe.version(), "aaaaaaa+1111");
  assert.equal(unread.probe.updateVersion(), "aaaaaaa+3333");

  // Trees that share a prefix are cut just past it.
  const close = probeHarness({ revision: "a".repeat(40), fingerprint: "12345aaa" });
  close.set({ revision: "a".repeat(40), fingerprint: "12345aaa", dirty: true });
  await close.probe.refresh();
  close.set({ revision: "a".repeat(40), fingerprint: "12345bbb", dirty: true });
  await close.probe.refresh();
  assert.equal(close.probe.version(), "aaaaaaa+12345a");
  assert.equal(close.probe.updateVersion(), "aaaaaaa+12345b");
});

test("the pair the board draws stays short enough for the phone's Settings row", async () => {
  const tree = (seed: string) => seed.repeat(64).slice(0, 64);
  const h = probeHarness({ revision: "3cab2d7e".repeat(5), fingerprint: tree("9f3") });
  h.set({ revision: "3cab2d7e".repeat(5), fingerprint: tree("9f3"), dirty: true });
  await h.probe.refresh();
  for (const [revision, dirty] of [["3cab2d7e".repeat(5), true], ["4d01aa9c".repeat(5), true], ["4d01aa9c".repeat(5), false]] as const) {
    h.set({ revision, fingerprint: tree("a07"), dirty });
    await h.probe.refresh();
    const pair = `${h.probe.version()} → ${h.probe.updateVersion()}`;
    assert.ok(pair.length <= 30, `${pair} is ${pair.length} characters`);
  }
});

test("committing the edits a dirty build was made from keeps naming that build dirty", async () => {
  const h = probeHarness({ revision: "a".repeat(40), fingerprint: "f2" });
  h.set({ revision: "a".repeat(40), fingerprint: "f2", dirty: true });
  await h.probe.refresh();
  h.set({ revision: "b".repeat(40), fingerprint: "f2", dirty: false });
  await h.probe.refresh();
  assert.equal(h.probe.updateAvailable(), false, "the same tree, so nothing to build");
  assert.equal(h.probe.version(), "aaaaaaa-dirty");
});

test("without a reading or a fingerprinted build, the update stays offered", async () => {
  const legacy = probeHarness({ revision: "a".repeat(40) });
  await legacy.probe.refresh();
  assert.equal(legacy.probe.updateAvailable(), true);

  const failing = createSourceUpdateProbe({
    running: () => ({ revision: "a".repeat(40), fingerprint: "f1" }),
    observe: async () => { throw new Error("git is gone"); },
    onError: () => {},
  });
  await failing.refresh();
  assert.equal(failing.updateAvailable(), true);
});

test("-dirty covers what the fingerprint reads, gitignored or not, and nothing it skips", async () => {
  const source = sourceFixture();
  try {
    writeFileSync(join(source, ".gitignore"), "runtime/\n.env\npackages/web/dist/\n");
    git(source, "init", "-q");
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "init");
    assert.equal((await observeSource(source)).dirty, false);
    // Skipped by the fingerprint as well as gitignored: still clean.
    writeFileSync(join(source, "packages", "web", "dist", "more.js"), "generated\n");
    mkdirSync(join(source, "src", "node_modules"), { recursive: true });
    writeFileSync(join(source, "src", "node_modules", "dep.js"), "dep\n");
    const clean = await observeSource(source);
    assert.equal(clean.dirty, false);
    // Gitignored but fingerprinted: the fingerprint moves, so the label must too.
    mkdirSync(join(source, "packages", "server-release", "runtime"), { recursive: true });
    writeFileSync(join(source, "packages", "server-release", "runtime", "index.js"), "built\n");
    const ignored = await observeSource(source);
    assert.notEqual(ignored.fingerprint, clean.fingerprint);
    assert.equal(ignored.dirty, true);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test("statusTouchesFingerprint reads -z porcelain, renames included", () => {
  assert.equal(statusTouchesFingerprint(""), false);
  assert.equal(statusTouchesFingerprint("!! packages/web/dist/\0!! node_modules/\0?? src/x.tsbuildinfo\0"), false);
  assert.equal(statusTouchesFingerprint("!! packages/server-release/runtime/\0"), true);
  assert.equal(statusTouchesFingerprint("!! packages/relay/.wrangler/\0"), false, "wrangler's scratch is no input");
  assert.equal(statusTouchesFingerprint(" M src/index.ts\0"), true);
  assert.equal(statusTouchesFingerprint("R  src/new.ts\0src/old.ts\0"), true);
  assert.equal(statusTouchesFingerprint("?? src/name with spaces.ts\0"), true);
});

test("statusHasConflicts finds an unresolved conflict in an input, and only there", () => {
  assert.equal(statusHasConflicts(""), false);
  assert.equal(statusHasConflicts(" M src/index.ts\0?? src/new.ts\0"), false);
  for (const code of ["UU", "AA", "DU", "UD", "AU", "UA", "DD"]) assert.equal(statusHasConflicts(`${code} src/index.ts\0`), true, code);
  assert.equal(statusHasConflicts("UU packages/web/dist/out.js\0"), false, "a path the fingerprint skips");
  assert.equal(statusHasConflicts("R  src/new.ts\0UU src/old.ts\0"), false, "a rename's source path is no status code");
});

// An agent's half-done merge sat in the checkout, the phone offered an update, and by the tap the merge
// was aborted (colinhacks/frizz#154). A conflicted tree is never something to install.
test("a checkout stopped on a merge conflict offers no update until the merge is resolved", async () => {
  const source = sourceFixture();
  try {
    git(source, "init", "-q", "-b", "main");
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "init");
    git(source, "switch", "-q", "-c", "side");
    writeFileSync(join(source, "src", "index.ts"), "export const side = 1\n");
    git(source, "commit", "-q", "-am", "side");
    git(source, "switch", "-q", "main");
    writeFileSync(join(source, "src", "index.ts"), "export const main = 1\n");
    git(source, "commit", "-q", "-am", "main");
    let running: BuiltSource = { revision: git(source, "rev-parse", "HEAD"), fingerprint: relevantSourceFingerprint(source) };
    const probe = createSourceUpdateProbe({ running: () => running, observe: () => observeSource(source) });
    await probe.refresh();
    assert.equal(probe.updateAvailable(), false);

    assert.throws(() => git(source, "merge", "-q", "side"));
    const conflicted = await observeSource(source);
    assert.equal(conflicted.conflicted, true);
    assert.notEqual(conflicted.fingerprint, running.fingerprint, "the markers move the fingerprint");
    await probe.refresh();
    assert.equal(probe.updateAvailable(), false);
    assert.equal(probe.updateVersion(), undefined);

    writeFileSync(join(source, "src", "index.ts"), "export const merged = 1\n");
    git(source, "commit", "-q", "-am", "merge side");
    await probe.refresh();
    assert.equal(probe.updateAvailable(), true);
    assert.equal((await observeSource(source)).conflicted, undefined);
    running = { revision: git(source, "rev-parse", "HEAD"), fingerprint: relevantSourceFingerprint(source) };
    assert.equal(probe.updateAvailable(), false);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test("a reading that fails after a good one offers the update again, and says so once", async () => {
  let fail = false;
  const errors: unknown[] = [];
  const probe = createSourceUpdateProbe({
    running: () => ({ revision: "a".repeat(40), fingerprint: "f1" }),
    observe: async () => {
      if (fail) throw new Error("EACCES: permission denied, scandir 'packages/web'");
      return { revision: "a".repeat(40), fingerprint: "f1", dirty: false };
    },
    onError: (error) => errors.push(error),
  });
  await probe.refresh();
  assert.equal(probe.updateAvailable(), false);
  fail = true;
  await probe.refresh();
  await probe.refresh();
  assert.equal(probe.updateAvailable(), true, "the last good answer is not kept past a failure");
  assert.equal(probe.updateVersion(), undefined, "and names no target it cannot see");
  assert.equal(errors.length, 1);
});
