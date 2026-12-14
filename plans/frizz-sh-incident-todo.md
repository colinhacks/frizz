# frizz.sh incident — open to-dos (2026-10-08)

The [incident record](../packages/relay/README.md) covers the 2026-09-21 to 2026-10-08 compromise of the frizz.sh Workers. Clean builds replaced both Workers on 2026-10-08. The operator removed the local implant and signed out all board sessions.

## Already done (checked 2026-10-08 20:50 PDT)

- `frizz@0.13.8` and `frizz-server@0.15.17` are on npm, published from `46ab24bb`. They carry the 30-day session lifetime and the session epoch that signs out every older remote device once, and the zero-scope GitHub device flow.
- Every `@nubjs/*@0.9.4` package is deprecated (`@nubjs/types@0.9.4` is gone from npm).
- The operator applied the local mitigation.
- The affected board rotated its `session-key` and switched to a private name.
- Custom frizz.sh names (the GitHub-backed claim) were withdrawn from every menu and doc behind `CUSTOM_NAMES_OFFERED` in [`src/cloud.ts`](../src/cloud.ts) from 2026-10-08 to 2026-11-12, and are offered again (§ 2). A name already claimed kept renewing throughout, because a renewal is signed by the board's keypair and never touches GitHub.
- The live Workers were read and compared with source on 2026-11-05: both active versions rebuild from `2c8820df`'s tree, apart from compiler output. Routes, domains, crons, DNS and members match the baseline, neither Worker holds a secret, and the token stolen in September no longer exists. `scripts/cloudflare-tokens.mjs --audit --out=<dir>` takes that snapshot.
- **The first CI deploy ran on 2026-11-06** ([run 42276521274](https://github.com/colinhacks/frizz/actions/runs/42276521274), from `44fb6e56`). Rebuilding both Workers at that commit gives the deployed code exactly, apart from `// ../` path comments, and `scripts/verify-relay-live.mjs` passes 20/20. The deploy token is revoked, `workers-drift` runs every 30 minutes on its own token, and DNSSEC is on for `frizz.sh`.

## 1. Deploy the Workers from CI — one sitting per deploy

The workflows exist ([`workers-deploy.yml`](../.github/workflows/workers-deploy.yml), [`workers-drift.yml`](../.github/workflows/workers-drift.yml)), and the `workers-deploy` environment lets only `main` deploy. It asks for no reviewer since 2026-11-11, because the maintainer's Authorize click that mints each deploy token is the approval. It holds no token, on purpose: a deploy token exists only for the hour around a deploy ([`scripts/cloudflare-tokens.mjs`](../scripts/cloudflare-tokens.mjs) says why). `workers-drift` is disabled until its read token exists. The live registrar is older than `main` and lacks the refusal of any GitHub token that carries a scope (`6acda883`), which matters because Frizz before 0.13.8 still sends `gh auth token` on a custom-name claim.

The commands are in that script's header. In order:

1. Sign in: `env -u NODE_COMPAT nub scripts/cloudflare-oauth.mjs --job=deploy <dir>` in a background shell prints a link, and the maintainer picks the Frizz account and selects Authorize (2026-11-09). Each step below is then a verb written to `<dir>/verbs`. Only if the OAuth client is unusable: the maintainer makes a token from [this prefilled form](https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22account_api_tokens%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22zone%22%2C%22type%22%3A%22read%22%7D%5D&accountId=*&zoneId=all&name=frizz%20one-day%20sitting), signed in as an account administrator: Account API Tokens Edit, Account Settings Read and Zone Read. The form can't preselect an account or an expiry, so set Account Resources to the Frizz account and the expiry to the next day by hand. It's handed over on a `kind: secret` card and goes into the environment only. The **Create Additional Tokens** template doesn't work here, because it has no access to any account.
2. `--audit --out=<dir>`: read what it saved, including the `CLAIMS` keys, against the previous snapshot. A finding stops here. `--dry-run` lists the account's Workers permission groups, in case the deploy token can be narrowed to the two scripts.
3. `--only=drift`, then `gh workflow enable workers-drift.yml`, push `main`, and dispatch it. This first run must fail, naming the 2026-10-08 versions, which is the proof it can.
4. `--only=deploy`, then dispatch `workers-deploy.yml` with target `both` within the hour.
5. `--revoke-deploy`, then `nub scripts/verify-relay-live.mjs`.
6. Set `FRIZZ_WATCHED_CLAIM` to the board label in both the repository Actions secrets and the ignored `.local/worker-ids.json`. Check the corresponding public key in `BASELINE.claims` in `scripts/workers-drift.mjs`.
7. Dispatch drift again. `--only=deploy` added the new token's id to `WORKERS_CI_AUTHOR`, because an account-owned token uploads as its own id with no address (first seen 2026-11-06). Every token the script mints also goes into `WORKERS_MINTED_TOKENS`, so the audit log's create and revoke of the sitting's own tokens pass, and so does the settings write beside each CI upload (2026-11-11; before that, every deploy failed about four runs). Two things can keep it red:
   - **The sitting's own changes.** Any other change in the audit log that CI would not make fails the check until it is two hours old, including removing a member or turning on DNSSEC.
   - **Something CI's own run does.** Add it to `JUDGED_BY_VERSION` only if `checkAccount` already compares what that action can change.
8. `exit`, which revokes the sign-in. A dashboard-made token from step 1 is deleted by the maintainer instead.

## 2. Bring custom names back

For the initial trial, only a test board used a custom name.

**One name by hand.** A board's own name needs no GitHub app and no release. Create its key and save `{"hostname":"<name>.frizz.sh","claim":"<name>","serve":"relay"}` as `cloud.json`. The record is `{"pubkey":"<key>","tunnelId":"","port":9393,"claimedAt":<ms>,"renewedAt":<ms>}`. Since 2026-11-12 the registry is the D1 database `frizz-registrar-claims`, so the row goes in its `claims` table (`name`, `record`) and the key in `owners` (`pubkey`, `name`), and the same record goes in KV as `claim:<name>` in `frizz-registrar-CLAIMS` for the relay. A row in KV alone is one the registrar no longer sees, and the next claim of that name overwrites it. Renewals then use the key alone. No stored token can write either store, on purpose. End users never do any of this: the R pane claims through the registrar, and the wildcard record already covers every name.

The trial ran from 2026-11-06 to 2026-11-07 on launcher 0.13.15 and server 0.15.46. The trial name stopped renewing when the board returned to a random name. An unrenewed claim expires after 30 days.

Before any name returns, including one set up by hand for a single board:

- **The board runs the remote gate.** `/_frizz/control/status` reads `launcherVersion` 0.13.15 or later, and the server is 0.15.46 or later. The fix for forged relay headers is in the shell, so updating the server alone leaves it out, and only restarting `npx frizz` replaces a running launcher.
- **Old sessions are gone.** `frizz --sign-out all` rotates the `session-key`.
- **The browser is clean.** The maintainer clears `frizz.sh` site data right before the name returns, which removes any service worker an earlier relay build left.
- **The name is free, and is claimed in the same sitting.** Once the registrar takes only a username's own account (below), only that account can claim it; before that deploy, any GitHub sign-in from an account over 30 days old can.
- **The gate holds through the live relay.** With a real session and from outside the Mac, a forged frame is refused, and so are minting a sign-in link and the session directory, at both access levels. Under read and answer, `dispatch` through the name answers 403 `remote_refused`. Under full control, the default since `58aebc5f`, it starts a thread. A server without that commit keeps every session at read and answer, whatever `cloud.json` says. The local verifiers test the Worker and the gate separately, so this is the first run through both.

**No second GitHub app (2026-11-07).** A claim proves its account with the user token of Frizz's own GitHub sign-in, the Frizz Agent Console App the board already holds (`src/github-claim-identity.ts`), and the R pane offers the signed-in login as the name. The maintainer dropped the zero-scope rule: the registrar deploys from the same workflow, token and approval as the relay, and a hijacked relay already has full control of every board serving through it. The registrar accepts only a token GitHub reports as issued to that App (`X-OAuth-Client-Id`), so a `gh` CLI token, a personal access token or another app's token cannot claim.

**A custom name is the account's own GitHub username, and nothing else (maintainer, 2026-11-07).** The registrar refuses any other name as `not-your-github-username`, and the R pane has no name to type: it offers the signed-in login and claims it on enter. A hand-written row keeps renewing by its key while its board serves it. Once a manual claim lapses, only the matching GitHub account can reclaim that name. **Random names are never reused (2026-11-07):** a lapsed or swept random name keeps `retired:<name>` → its key, and every other key is refused it.

1. **The registrar half shipped** with the Workers deploy of 2026-11-11 (run 42955299530, `6cc6d4c69`): it takes the App's token, refuses any name but the account's own username, never reuses a random name, and lets a key step from a random name to a custom one.
2. **The registrar and relay were hardened first, and deployed on 2026-11-12** ([run 43275157249](https://github.com/colinhacks/frizz/actions/runs/43275157249), `eee5c8210`, both Workers), at the maintainer's choice of "harden the registrar first, then switch", and a second security review was folded in ([`frizz-sh-claim-review-2026-11-11.md`](frizz-sh-claim-review-2026-11-11.md) has what each finding became):
   - **Claims serialize in D1.** Every claim runs behind one lock row, so the one-per limits hold when claims arrive together. Budgets are exact, and a ceiling covers new random names across every network.
   - **Nobody chooses a random name.** A new one must be one of the 64 derived from the claiming key.
   - **A custom name follows its account.** A fresh token for the same account id takes it back from another key.
   - **A session works only under the name that issued it,** and so does a sign-in code. A board that claims a name afresh signs out every session under it.
   - **The relay forgets a holder when the name moves.** It closes a board whose key lost the name, spends each handshake on use, and keeps nothing cached across keys.
3. **The switch is on (2026-11-12):** `CUSTOM_NAMES_OFFERED = true` in [`src/cloud.ts`](../src/cloud.ts), after the deploy above passed `verify-relay-live.mjs` (21/21), the review's relay attacks against the live relay, and a live claim check (derived names taken, a chosen random name refused as `bad-version`, a pre-D1 name still held, non-JSON refused). The next shell release carries the flag to everyone, and with it derived random names: until then a published launcher (0.13.19 and older) that asks for a NEW random name is refused `bad-version`. `FRIZZ_CUSTOM_NAMES=0` withdraws custom names for one process; setting the constant back to `false` withdraws them for everyone.
4. **Custom → random is decided (2026-11-11, `e93e0d08f`):** any name gives way to a new random one, and a random name gives way to a custom one. Only one custom name for another is refused (`one-name-per-key`), until the first lapses 30 days after it was last served.

## 3. How the SSH key and the Cloudflare token left the Mac

Still unknown. The relay is not supported as the route: [`frizz-sh-relay-terminal-gate.md`](frizz-sh-relay-terminal-gate.md) (2026-11-05) found that a stranger holding only the subdomain could not get code execution in any published relay version. It also found that a hostile relay needs no visitor and no cookie: a frame carrying both `host` and `Host` makes a board judge the request as loopback.

## 4. Make the relay unable to read traffic

[`plans/blind-relay.md`](blind-relay.md) is the design: the relay carries ciphertext it cannot read or forge, so whoever can deploy the Worker no longer controls every board. Not started.

## 5. Host investigation

Keep the host inventory, evidence locations and recovery checklist in the private incident record. The original route of exposure remains unknown.
