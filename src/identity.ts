/**
 * The keys that own this machine's `<name>.frizz.sh` names. One loader for the shell and the server alike,
 * in packages/server/src/claim-identity.ts: its header says what is on disk and why.
 */
export {
  claimIdentityFingerprint,
  claimIdentityPath,
  loadOrCreateClaimIdentity,
  postQuantumSeedPath,
} from "@frizz/server/claim-identity";
