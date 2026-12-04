import assert from "node:assert/strict"
import test from "node:test"
import { railCountsPollMs } from "./projectsQueries.ts"

test("the rail's counts are polled every 5s on the machine's own tab and every 30s from anywhere else", () => {
  for (const local of ["http://127.0.0.1:4930/", "http://localhost:5175/project/frizz/", "http://[::1]:4930/"]) assert.equal(railCountsPollMs(local), 5_000, local)
  for (const remote of ["https://ada.frizz.sh/", "https://board.example.ts.net/", "http://192.168.1.20:4930/"]) assert.equal(railCountsPollMs(remote), 30_000, remote)
  assert.equal(railCountsPollMs(undefined), 5_000, "outside a browser")
})
