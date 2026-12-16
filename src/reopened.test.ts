import assert from "node:assert/strict";
import { test } from "node:test";
import { awaitRemoteLink, describeReopened, readRemoteLink } from "./reopened.ts";

const NOW = Date.parse("2026-01-01T12:00:00Z");
const down = (ms: number) => describeReopened({ hostname: "ada.frizz.sh", connected: false, since: NOW - ms }, "frizz-dev", { now: NOW });

test("a joined board's address is shown whatever its connection is doing, and an outage carries its length", () => {
  const up = describeReopened({ hostname: "ada.frizz.sh", connected: true, since: 0 }, "frizz-dev", { now: NOW });
  assert.equal(up.address, "https://ada.frizz.sh/");
  assert.equal(up.warning, undefined);
  // A tunnel or a proxy: this launcher cannot tell, so it claims nothing.
  assert.equal(describeReopened({ hostname: "board.example.com" }, "frizz-dev", { now: NOW }).warning, undefined);
  // Reconnecting after a blip is not an outage.
  assert.equal(down(20_000).warning, undefined);
  assert.equal(down(20_000).address, "https://ada.frizz.sh/");
  for (const [ms, reading] of [[4 * 60_000, "4m"], [(17 * 60 + 37) * 60_000, "17h 37m"], [51 * 3_600_000, "2d 3h"]] as const)
    assert.match(down(ms).warning ?? "", new RegExp(`\\b${reading}\\b`));
});

test("a relay that gave the name away warns at once, and offers no address it can no longer serve", async () => {
  const remote = await readRemoteLink(1, (async () => new Response(JSON.stringify({ remote: { hostname: "ada.frizz.sh", connected: false, since: NOW, gaveUp: true } }))) as typeof fetch);
  assert.equal(remote?.gaveUp, true);
  const lost = describeReopened(remote, "frizz-dev", { now: NOW });
  assert.ok(lost.warning);
  assert.equal(lost.address, undefined);
  // The same moment of an ordinary drop is a blip, not yet worth a warning.
  assert.equal(down(0).warning, undefined);
});

test("a board that says nothing about its address is joined without one", async () => {
  const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  assert.equal(await readRemoteLink(1, answer({ state: "ready" })), undefined);
  assert.equal(await readRemoteLink(1, answer({ remote: { connected: true } })), undefined);
  assert.equal(await readRemoteLink(1, answer({}, 403)), undefined);
  assert.equal(await readRemoteLink(1, (async () => { throw new Error("refused"); }) as typeof fetch), undefined);
  assert.deepEqual(await readRemoteLink(1, answer({ remote: { hostname: "ada.frizz.sh", connected: false, since: 5 } })), { hostname: "ada.frizz.sh", connected: false, since: 5 });
  assert.equal(describeReopened(undefined, "frizz-dev").address, undefined);
});

test("a board that was just restarted is given the moment it takes to set up its saved address", async () => {
  const answers = [{}, { remote: { hostname: "ada.frizz.sh", connected: false, since: 1 } }, { remote: { hostname: "ada.frizz.sh", connected: true, since: 2 } }];
  let asked = 0;
  const fetcher = (async () => new Response(JSON.stringify(answers[Math.min(asked++, answers.length - 1)]))) as typeof fetch;
  assert.equal((await awaitRemoteLink(1, { fetcher, sleep: async () => {} }))?.connected, true);
  // A connection that stays down is reported as it is rather than waited on.
  answers.pop();
  asked = 0;
  assert.equal((await awaitRemoteLink(1, { fetcher, attempts: 4, sleep: async () => {} }))?.connected, false);
  assert.equal(asked, 4);
});
