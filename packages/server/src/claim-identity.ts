import { chmodSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js"
import {
  type ClaimIdentity,
  claimIdentityFromPrivateKey,
  exportClaimPrivateKey,
  exportClaimPublicKey,
  generateClaimIdentity,
  ML_DSA_65_SEED_BYTES,
  type PostQuantumSigner,
  toBase64Url,
} from "@frizz/shared/claim"
import { frizzPaths } from "./frizz-paths.ts"

/**
 * The keys that own this machine's `<name>.frizz.sh` names, on disk. THE ONE COPY: the shell
 * (src/identity.ts, which renews names and dials the relay) and the server (remote-setup/claim.ts, the R
 * menu's claim) both load it from here. Until 2026-12-04 each had its own loader for the same file, and a
 * second key file would have had to be taught to both.
 *
 * There is no account behind a claimed name — the keys ARE the account, which is what lets the feature
 * exist without Frizz growing a login. Ownership moves the way an SSH key does: copy the files.
 *
 * Two files, both 0600 in the state root:
 * - `identity.key`, the Ed25519 private key (PKCS#8), as it has always been.
 * - `identity-pq.key`, the 32-byte seed of the ML-DSA-65 key beside it (2026-12-04; packages/shared/src/
 *   claim.ts says why). A second file rather than a new format for the first, so a Frizz from before still
 *   reads `identity.key`. Made on first use, which is how an existing machine gets its half: the next
 *   claim it signs binds the key to its name.
 *
 * ML-DSA here is @noble/post-quantum, not Web Crypto: Node 22, which Frizz supports, has no ML-DSA in Web
 * Crypto. The Workers verify with Web Crypto's, and claim-identity.test.ts holds the two to one another.
 */

/**
 * One key per machine, beside the rest of Frizz's user-level state — which means the STATE ROOT
 * frizz-paths.ts resolves, not a literal `~/.frizz`. It was the literal until 2026-08-28: on a machine
 * that had never had a `~/.frizz` (every fresh install since the XDG split), the first claim created
 * one, and from then on frizz-paths.ts read that directory's existence as "legacy install" and routed
 * every root there — the registry, the projects and the database written under the XDG roots looked
 * gone. A machine that already has `~/.frizz` resolves to the same file as before.
 *
 * `env` is for the one caller that resolves two homes under two environments at once: the sandbox,
 * which links the operator's keys (their XDG roots in force) into a throwaway home (those roots dropped).
 */
export function claimIdentityPath(home = homedir(), env?: NodeJS.ProcessEnv): string {
  return join(frizzPaths({ home, env }).state, "identity.key")
}

/** The ML-DSA-65 seed, beside `identity.key`. */
export function postQuantumSeedPath(home = homedir(), env?: NodeJS.ProcessEnv): string {
  return join(frizzPaths({ home, env }).state, "identity-pq.key")
}

/** The ML-DSA-65 half from its seed. Deterministic (FIPS 204 KeyGen): one seed, one keypair, anywhere. */
export function postQuantumSigner(seed: Uint8Array): PostQuantumSigner {
  if (seed.byteLength !== ML_DSA_65_SEED_BYTES) throw new Error(`an ML-DSA-65 seed is ${ML_DSA_65_SEED_BYTES} bytes`)
  const { publicKey, secretKey } = ml_dsa65.keygen(seed)
  return {
    publicKey: toBase64Url(publicKey),
    sign: async (message) => ml_dsa65.sign(message, secretKey),
  }
}

function restoreMessage(path: string): string {
  return `${path} is not a usable Frizz identity key. It is what proves you own your frizz.sh name, so it is not replaced automatically — restore it from a backup, or delete it to claim a new name.`
}

/**
 * Write a key file at 0600, refusing to replace one: two processes minting at once must agree on one key.
 * Through a link that points nowhere yet, which is how a sandbox shares the operator's keys before they
 * exist (launcher.ts): an exclusive create refuses the link itself, so it is followed by hand.
 */
function writeKeyFile(file: string, bytes: Uint8Array): boolean {
  let path = file
  try {
    if (lstatSync(file).isSymbolicLink()) path = resolve(dirname(file), readlinkSync(file))
  } catch {
    // Nothing there yet.
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    // 0600 before anything is written: a world-readable identity is a name anyone on the box can take.
    writeFileSync(path, bytes, { mode: 0o600, flag: "wx" })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
    throw error
  }
  try { chmodSync(path, 0o600) } catch { /* Windows */ }
  return true
}

function readKeyFile(path: string): Buffer | undefined {
  try {
    return readFileSync(path)
  } catch {
    return undefined
  }
}

/**
 * Load the identity, or mint whatever half is missing.
 *
 * DELIBERATELY NOT the same policy as the session key, which replaces a corrupt file and moves on.
 * That is right there — the worst case is signing devices out. Here the worst case is that someone's
 * name silently stops being theirs, and they find out when a renewal is refused rather than at the
 * moment the file broke. So an unreadable key is an ERROR naming the file: it is recoverable from a
 * backup, and it must never be papered over by quietly generating a different identity.
 */
export async function loadOrCreateClaimIdentity(home = homedir()): Promise<ClaimIdentity> {
  const path = claimIdentityPath(home)
  let ed: CryptoKeyPair | null
  const stored = readKeyFile(path)
  if (stored !== undefined) {
    ed = await claimIdentityFromPrivateKey(new Uint8Array(stored))
    if (!ed) throw new Error(restoreMessage(path))
  } else {
    const minted = await generateClaimIdentity({ postQuantum: false })
    if (writeKeyFile(path, await exportClaimPrivateKey(minted.privateKey))) ed = minted
    else ed = await claimIdentityFromPrivateKey(new Uint8Array(readFileSync(path)))
    if (!ed) throw new Error(restoreMessage(path))
  }

  const pqPath = postQuantumSeedPath(home)
  let seed = readKeyFile(pqPath)
  if (seed === undefined) {
    const minted = crypto.getRandomValues(new Uint8Array(ML_DSA_65_SEED_BYTES))
    seed = writeKeyFile(pqPath, minted) ? Buffer.from(minted) : readFileSync(pqPath)
  }
  if (seed.byteLength !== ML_DSA_65_SEED_BYTES) throw new Error(restoreMessage(pqPath))
  return { privateKey: ed.privateKey, publicKey: ed.publicKey, pq: postQuantumSigner(new Uint8Array(seed)) }
}

/** The Ed25519 public half, base64url — what the registry keys a name's owner by. */
export async function claimIdentityFingerprint(identity: CryptoKeyPair): Promise<string> {
  return exportClaimPublicKey(identity.publicKey)
}
