// frizz.sh names the agents Frizz runs in seven places, and each one is a separate copy of the list: the
// link preview, the hero, a feature heading, the architecture diagram. Antigravity became a backend on
// 2026-11-20 and the README named it, but every one of those seven still said "Claude Code, Codex and
// OpenCode" on 2026-12-09, so a link shared anywhere previewed a Frizz without it.
//
// So every sentence on the page that names Codex names each first-class backend (`Backend` in
// @frizz/shared, less `acp`, whose agents are too many to list in a sentence). A new backend fails here
// until it has a label below and the page names it. An image's alt text describes its screenshot, not
// the product, and is left out.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

const repo = dirname(import.meta.dirname);

const LABELS = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity" };

function backends() {
  const shared = readFileSync(join(repo, "packages", "shared", "src", "index.ts"), "utf8");
  const members = shared.match(/export const Backend = z\.enum\(\[([^\]]*)\]\)/)?.[1];
  assert.ok(members, "`Backend` in packages/shared/src/index.ts has moved; point this test at it");
  return [...members.matchAll(/"([^"]+)"/g)].map((match) => match[1]).filter((id) => id !== "acp");
}

test("every first-class backend has a label here", () => {
  for (const id of backends()) assert.ok(LABELS[id], `backend \`${id}\` has no label in scripts/site-agents.test.mjs`);
});

test("every list of agents on frizz.sh names every first-class backend", () => {
  const page = readFileSync(join(repo, "site", "index.html"), "utf8")
    .replace(/\balt="[^"]*"/g, "")
    .replace(/&nbsp;/g, " ");
  const lists = page.split("\n").filter((line) => /\bCodex\b/.test(line));
  assert.ok(lists.length > 0, "site/index.html names no agents at all");
  for (const line of lists) {
    const missing = backends().map((id) => LABELS[id]).filter((label) => !line.includes(label));
    assert.deepEqual(missing, [], `site/index.html names Codex without ${missing.join(", ")}:\n${line.trim()}`);
  }
});
