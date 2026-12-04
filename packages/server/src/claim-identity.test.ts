import assert from "node:assert/strict"
import test from "node:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ED25519_ONLY_CUTOFF_MS,
  exportClaimPrivateKey,
  exportClaimPublicKey,
  generateClaimIdentity,
  importPostQuantumPublicKey,
  signClaim,
  toBase64Url,
  verifyClaim,
  verifyPostQuantum,
} from "@frizz/shared/claim"
import { claimIdentityPath, loadOrCreateClaimIdentity, postQuantumSeedPath, postQuantumSigner } from "./claim-identity.ts"

// A SET XDG variable outranks the throwaway home in frizz-paths.ts; without this an XDG-configured machine
// would mint keys in the operator's real state root.
for (const name of ["XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) delete process.env[name]

const NOW = ED25519_ONLY_CUTOFF_MS + 24 * 60 * 60_000

function withHome(run: (home: string) => Promise<void>) {
  return async () => {
    const home = mkdtempSync(join(tmpdir(), "frizz-claim-identity-"))
    try {
      await run(home)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
}

test("both halves are minted once, at 0600, and come back the same on every load", withHome(async (home) => {
  const first = await loadOrCreateClaimIdentity(home)
  const second = await loadOrCreateClaimIdentity(home)
  assert.equal(await exportClaimPublicKey(second.publicKey), await exportClaimPublicKey(first.publicKey))
  assert.ok(first.pq && second.pq)
  assert.equal(second.pq.publicKey, first.pq.publicKey, "the ML-DSA key changed between launches: the name would refuse it")
  assert.equal(readFileSync(postQuantumSeedPath(home)).byteLength, 32)
  for (const path of [claimIdentityPath(home), postQuantumSeedPath(home)]) assert.equal(statSync(path).mode & 0o777, 0o600, path)
}))

test("a machine from before keeps its Ed25519 key and gains the ML-DSA half beside it", withHome(async (home) => {
  // What every existing board does on its first start after the update: identity.key is untouched, so a
  // Frizz from before still reads it, and the next claim binds the new half to the name.
  const old = await generateClaimIdentity({ postQuantum: false })
  const { mkdirSync } = await import("node:fs")
  mkdirSync(join(claimIdentityPath(home), ".."), { recursive: true })
  const pkcs8 = await exportClaimPrivateKey(old.privateKey)
  writeFileSync(claimIdentityPath(home), pkcs8, { mode: 0o600 })
  const loaded = await loadOrCreateClaimIdentity(home)
  assert.equal(await exportClaimPublicKey(loaded.publicKey), await exportClaimPublicKey(old.publicKey))
  assert.deepEqual(new Uint8Array(readFileSync(claimIdentityPath(home))), pkcs8, "identity.key was rewritten")
  assert.ok(existsSync(postQuantumSeedPath(home)))
  const verdict = await verifyClaim(await signClaim({ name: "colin", port: 9393, issuedAt: NOW }, loaded), NOW)
  assert.ok(verdict.ok, JSON.stringify(verdict))
  assert.equal(verdict.payload.pq, loaded.pq!.publicKey)
}))

test("an unreadable ML-DSA seed is an error naming the file, never quietly replaced", withHome(async (home) => {
  await loadOrCreateClaimIdentity(home)
  writeFileSync(postQuantumSeedPath(home), Buffer.alloc(5))
  await assert.rejects(loadOrCreateClaimIdentity(home), /identity-pq\.key is not a usable Frizz identity key/u)
  assert.equal(readFileSync(postQuantumSeedPath(home)).byteLength, 5, "the broken file is left for recovery")
}))

test("keys are minted through a link that points nowhere yet, as a sandbox shares them", withHome(async (home) => {
  // launcher.ts links the operator's key paths into a sandbox before they exist, so a first claim there
  // mints the REAL keys. An exclusive create refuses the link itself, so the loader follows it.
  const real = join(home, "real")
  const sandbox = join(home, "sandbox")
  const { mkdirSync } = await import("node:fs")
  for (const path of [claimIdentityPath(real), claimIdentityPath(sandbox)]) mkdirSync(join(path, ".."), { recursive: true })
  symlinkSync(claimIdentityPath(real), claimIdentityPath(sandbox))
  symlinkSync(postQuantumSeedPath(real), postQuantumSeedPath(sandbox))
  const minted = await loadOrCreateClaimIdentity(sandbox)
  const back = await loadOrCreateClaimIdentity(real)
  assert.equal(await exportClaimPublicKey(back.publicKey), await exportClaimPublicKey(minted.publicKey))
  assert.equal(back.pq!.publicKey, minted.pq!.publicKey)
}))

test("the board's ML-DSA signer is the one Web Crypto checks: same key from one seed, and its signatures verify", async () => {
  // The board signs with @noble/post-quantum (Node 22 has no ML-DSA in Web Crypto); the Workers verify with
  // Web Crypto's. Node 26 has it, so the two are held to each other here.
  const seed = crypto.getRandomValues(new Uint8Array(32))
  const signer = postQuantumSigner(seed)
  const native = await crypto.subtle.importKey("raw-seed" as "raw", seed, { name: "ML-DSA-65" }, true, ["sign"])
  const jwk = (await crypto.subtle.exportKey("jwk", native)) as JsonWebKey & { pub?: string }
  assert.equal(signer.publicKey, jwk.pub, "one seed gave two keys")
  const message = new TextEncoder().encode("frizz-relay-hybrid:v1:ada")
  const key = await importPostQuantumPublicKey(signer.publicKey)
  assert.ok(key)
  const signature = toBase64Url(await signer.sign(message))
  assert.equal(await verifyPostQuantum(key, signature, message), true)
  const tampered = message.slice()
  tampered[0]! ^= 1
  assert.equal(await verifyPostQuantum(key, signature, tampered), false)
  assert.throws(() => postQuantumSigner(new Uint8Array(31)), /32 bytes/u)
})
