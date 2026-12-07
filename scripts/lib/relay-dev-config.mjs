// The `wrangler dev` config the relay e2e scripts run the real relay Worker under, on `*.localhost`.
//
// ITS RUNTIME SETTINGS ARE READ FROM packages/relay/wrangler.toml, never written out again here. Both e2e
// scripts used to spell `compatibility_date` by hand, so when production gained a compatibility flag
// (`webcrypto_modern_algorithms`, 2026-12-04, without which no ML-DSA signature verifies) a copy would have
// run a different runtime from the one deployed. Only what has to differ is written here: no `[[routes]]`
// (`wrangler dev` builds every request URL from a route pattern, so `*.frizz.sh` would turn each request
// into `frizz.sh`, which the relay refuses), and the zone `localhost`.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

/** The production relay's `compatibility_date` and `compatibility_flags` lines, as written. */
export function relayRuntimeLines(toml = readFileSync(join(repo, "packages/relay/wrangler.toml"), "utf8")) {
  const lines = toml.split("\n").filter((line) => /^compatibility_(date|flags)\s*=/.test(line));
  if (!lines.some((line) => line.startsWith("compatibility_date"))) throw new Error("packages/relay/wrangler.toml has no compatibility_date");
  return lines;
}

/** The whole dev config, as text. */
export function relayDevConfig() {
  return [
    'name = "frizz-relay-dev"',
    `main = "${join(repo, "packages/relay/src/worker.ts")}"`,
    ...relayRuntimeLines(),
    "",
    "[vars]",
    'FRIZZ_ZONE = "localhost"',
    "",
    "[[durable_objects.bindings]]",
    'name = "BOARD"',
    'class_name = "Board"',
    "",
    "[[migrations]]",
    'tag = "v1"',
    'new_sqlite_classes = ["Board"]',
    "",
    "[[kv_namespaces]]",
    'binding = "CLAIMS"',
    'id = "aa4a9c11473d4511a556e3e3a6857058"',
    "",
  ].join("\n");
}
