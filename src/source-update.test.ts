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
  statusTouchesFingerprint,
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
    git(source, "init", "-q");
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "init");
    const head = git(source, "rev-parse", "HEAD");
    const clean = await observeSource(source);
    assert.deepEqual(clean, { revision: head, fingerprint: relevantSourceFingerprint(source), dirty: false });
    // Outside the closure: neither the fingerprint nor the dirty mark moves.
    writeFileSync(join(source, "plans", "notes.md"), "edited\n");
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
  await h.probe.refresh();
  assert.equal(h.reads(), before + 1, "concurrent reads coalesce into one refresh");
  assert.equal(h.probe.updateAvailable(), true);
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
  assert.equal(statusTouchesFingerprint(" M src/index.ts\0"), true);
  assert.equal(statusTouchesFingerprint("R  src/new.ts\0src/old.ts\0"), true);
  assert.equal(statusTouchesFingerprint("?? src/name with spaces.ts\0"), true);
});

test("a failed reading forgets the last answer, so the update is offered again", async () => {
  let fail = false;
  const probe = createSourceUpdateProbe({
    running: () => ({ revision: "a".repeat(40), fingerprint: "f1" }),
    observe: async () => {
      if (fail) throw new Error("ENOENT: a file vanished mid-walk");
      return { revision: "a".repeat(40), fingerprint: "f1", dirty: false };
    },
    onError: () => {},
  });
  await probe.refresh();
  assert.equal(probe.updateAvailable(), false);
  fail = true;
  await probe.refresh();
  assert.equal(probe.updateAvailable(), true);
  assert.equal(probe.updateVersion(), undefined);
});
