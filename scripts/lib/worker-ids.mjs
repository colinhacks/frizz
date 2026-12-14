// Both the uploader and the drift check use these same three Actions secrets. They identify
// resources, not credentials. Keep them out of the repository and the public deploy logs.
import { readFileSync, writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

const hex = /^[0-9a-f]{32}$/
const formats = {
  CLOUDFLARE_ACCOUNT_ID: hex,
  FRIZZ_CLAIMS_NAMESPACE_ID: hex,
  FRIZZ_CLAIMS_DATABASE_ID: /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/,
}
const driftFormats = {
  ...formats,
  FRIZZ_WATCHED_CLAIM: /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
}
const localSettings = new URL("../../.local/worker-ids.json", import.meta.url)

// A local operator keeps the IDs and drift's board label together in .local/worker-ids.json.
// Never mix two sets of IDs, or use anything from a checkout in CI.
function settings(required, env, file) {
  let source = env
  if (!env.CI && !env.GITHUB_ACTIONS && !Object.keys(driftFormats).some((key) => key in env)) {
    try {
      source = JSON.parse(readFileSync(file, "utf8"))
    } catch {
      throw new Error("Missing or invalid .local/worker-ids.json; supply all three Worker IDs (scripts/lib/worker-ids.mjs)")
    }
  }
  const ids = {}
  for (const [key, pattern] of Object.entries(required)) {
    const value = source?.[key]
    if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Missing or invalid Worker setting: ${key}`)
    ids[key] = value
  }
  return ids
}

export function workerIds(env = process.env, file = localSettings) {
  return settings(formats, env, file)
}

// Only drift and the operator's audit need the private board label, never the uploader.
export function driftSettings(env = process.env, file = localSettings) {
  return settings(driftFormats, env, file)
}

export function renderWorkerConfig(worker, ids) {
  let toml = readFileSync(new URL(`../../packages/${worker}/wrangler.toml`, import.meta.url), "utf8")
  for (const key of Object.keys(formats)) {
    if (worker === "relay" && key === "FRIZZ_CLAIMS_DATABASE_ID") continue
    const placeholder = `"__${key}__"`
    if (toml.split(placeholder).length !== 2) throw new Error(`Expected one ${key} in ${worker}/wrangler.toml`)
    toml = toml.replace(placeholder, JSON.stringify(ids[key]))
  }
  return toml
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ids = workerIds()
  for (const worker of ["registrar", "relay"]) {
    const file = new URL(`../../packages/${worker}/wrangler.deploy.toml`, import.meta.url)
    writeFileSync(file, renderWorkerConfig(worker, ids), { mode: 0o600, flag: "wx" })
  }
}
