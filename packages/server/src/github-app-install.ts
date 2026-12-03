import { FRIZZ_GITHUB_APP_INSTALL_URL, type GithubAppInstallGap } from "@frizz/shared"
import { runFrizzGh } from "./github-credential.ts"

// WHY A PRIVATE REPO FRIZZ CANNOT READ LOOKS LIKE ONE THAT DOES NOT EXIST.
//
// Frizz reads GitHub with a user token from its GitHub App (github-credential.ts). GitHub gives such a token
// only what both the person AND the App can see, and the App sees an account's private repositories only
// where it is installed. Everywhere else GitHub hides them: `gh` says "Could not resolve to a Repository" or
// HTTP 404, and search refuses it with a 422, the same answers a typo gets. On 2026-12-03 that sent a
// worker on a private repo of the operator's own account to poll its PR checks from a shell, because
// `frizzctl watch-pr add` was refused with a bare "Not Found" and nothing said that one install would fix it.
//
// The token can list the installations it reaches (`GET /user/installations`, which answers only for an
// App token), so a not-found on a repo whose owner is missing from that list names its cause exactly. Every
// read of Frizz's own credential that can meet a hidden repo asks here, so the watches and the issue picker
// read the same answer: `githubAppInstallGap` decides, and each caller words it for its own reader.

export { FRIZZ_GITHUB_APP_INSTALL_URL }

export interface GithubAppInstallation {
  account: string
  /** "User" or "Organization". */
  accountType: string
  /** "all" or "selected". */
  selection: string
  id: number
}

/** GitHub's ways of saying a repository is not there, which are also how it says one is hidden. An issue or
 *  PR number that does not exist ("Could not resolve to an Issue") is not one of them: the repo was found. */
export function readsAsRepoNotFound(reason: string): boolean {
  return /Could not resolve to a Repository|HTTP 404|\bNot Found\b/i.test(reason)
}

/** Settings page of one installation, where its repository access is changed. */
export function installationSettingsUrl(i: GithubAppInstallation): string {
  return i.accountType === "Organization"
    ? `https://github.com/organizations/${i.account}/settings/installations/${i.id}`
    : `https://github.com/settings/installations/${i.id}`
}

/** The missing install that explains a not-found on `owner`'s repository, given where the App is installed.
 *  Undefined when the App can see every repository of that owner: then the repo really is missing (or an
 *  SSO gate hides it), and the install is not the answer. */
export function githubAppInstallGap(owner: string, installations: GithubAppInstallation[]): GithubAppInstallGap | undefined {
  const installation = installations.find((i) => i.account.toLowerCase() === owner.toLowerCase())
  if (!installation) return { owner, selection: "none", url: FRIZZ_GITHUB_APP_INSTALL_URL }
  if (installation.selection === "selected") return { owner: installation.account, selection: "selected", url: installationSettingsUrl(installation) }
  return undefined
}

/** The gap as a worker reads it in a refused watch: one step to hand the human, and not polling instead. */
export function githubAppInstallHint(repo: string, gap: GithubAppInstallGap): string {
  const { owner, url } = gap
  if (gap.selection === "none") {
    return `Frizz's GitHub App is not installed on ${owner}, so its sign-in cannot see ${owner}'s private repositories, and GitHub answers for those exactly as for a repository that does not exist. ` +
      `If ${owner}/${repo} is spelled right, installing the App is the human's act: hand them the step "Install Frizz's GitHub App on ${owner}" with the link ${url} ` +
      `(pick ${owner}, then All repositories or just ${repo}), and register again once they have. Polling from a shell instead is the wrong fix.`
  }
  return `Frizz's GitHub App is installed on ${owner} for selected repositories only, and GitHub answers for a repository outside that selection exactly as for one that does not exist. ` +
    `If ${owner}/${repo} is spelled right, adding it is the human's act: hand them the step "Give Frizz's GitHub App access to ${owner}/${repo}" with the link ${url} ` +
    `(Repository access, add ${repo}), and register again once they have. Polling from a shell instead is the wrong fix.`
}

// A worker that re-registers a refused watch in a loop, or a picker re-fetched on every open, would ask
// GitHub for the same list each time. Installing the App changes the answer, so the list is held only
// briefly: a human who installs it and asks again a minute later is read fresh. A repo that becomes
// readable never reaches here at all, since the list is asked only after a read failed.
const INSTALLATIONS_TTL_MS = 60_000
let installationsMemo: { at: number; value: Promise<GithubAppInstallation[] | undefined> } | undefined

/** Where Frizz's App is installed, as its own sign-in sees it. Undefined when that cannot be asked: a
 *  pasted token that is not an App token (GitHub answers 403), signed out, or GitHub not answering. */
export function listGithubAppInstallations(now = Date.now()): Promise<GithubAppInstallation[] | undefined> {
  if (installationsMemo && now - installationsMemo.at < INSTALLATIONS_TTL_MS) return installationsMemo.value
  const value = fetchInstallations()
  installationsMemo = { at: now, value }
  return value
}

/** Tests only: forget the held list. */
export function resetGithubAppInstallationsMemo(): void {
  installationsMemo = undefined
}

async function fetchInstallations(): Promise<GithubAppInstallation[] | undefined> {
  try {
    const { stdout } = await runFrizzGh(
      ["api", "user/installations", "--paginate", "--jq", ".installations[] | [.account.login, .account.type, .repository_selection, .id] | @tsv"],
      { timeout: 15_000, maxBuffer: 1_000_000 },
    )
    return stdout.split("\n").flatMap((line) => {
      const [account, accountType, selection, id] = line.split("\t")
      const n = Number(id)
      return account && accountType && selection && Number.isSafeInteger(n) ? [{ account, accountType, selection, id: n }] : []
    })
  } catch {
    return undefined
  }
}

/** The missing install behind a read of `owner`'s repository that GitHub already answered as not found
 *  (the caller's to judge: `readsAsRepoNotFound`, or search's 422). Asks GitHub at most once a minute. */
export async function githubAppInstallGapFor(owner: string): Promise<GithubAppInstallGap | undefined> {
  const installations = await listGithubAppInstallations()
  return installations && githubAppInstallGap(owner, installations)
}

/** The `appInstall` field a refused watch probe carries when the missing install explains it. */
export async function appInstallField(owner: string, repo: string, reason: string): Promise<{ appInstall?: string }> {
  if (!readsAsRepoNotFound(reason)) return {}
  const gap = await githubAppInstallGapFor(owner)
  return gap ? { appInstall: githubAppInstallHint(repo, gap) } : {}
}
