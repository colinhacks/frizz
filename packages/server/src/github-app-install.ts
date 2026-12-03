import { runFrizzGh } from "./github-credential.ts"

// WHY A PRIVATE REPO FRIZZ CANNOT READ LOOKS LIKE ONE THAT DOES NOT EXIST.
//
// Frizz reads GitHub with a user token from its GitHub App (github-credential.ts). GitHub gives such a token
// only what both the person AND the App can see, and the App sees an account's private repositories only
// where it is installed. Everywhere else GitHub hides them: `gh` says "Could not resolve to a Repository" or
// HTTP 404, the same answer a typo gets. On 2026-12-03 that sent a worker on a private repo of the
// operator's own account to poll its PR checks from a shell, because `frizzctl watch-pr add` was refused
// with a bare "Not Found" and nothing said that one install would fix it.
//
// The token can list the installations it reaches (`GET /user/installations`, which answers only for an
// App token), so a not-found on a repo whose owner is missing from that list names its cause exactly.

export const FRIZZ_GITHUB_APP_INSTALL_URL = "https://github.com/apps/frizz-agent-console/installations/new"

export interface GithubAppInstallation {
  account: string
  /** "User" or "Organization". */
  accountType: string
  /** "all" or "selected". */
  selection: string
  id: number
}

/** gh's ways of saying a repository is not there, which is also how it says one is hidden. An issue or PR
 *  number that does not exist ("Could not resolve to an Issue") is not one of them: the repo was found. */
export function readsAsRepoNotFound(reason: string): boolean {
  return /Could not resolve to a Repository|HTTP 404|\bNot Found\b/i.test(reason)
}

/** Settings page of one installation, where its repository access is changed. */
export function installationSettingsUrl(i: GithubAppInstallation): string {
  return i.accountType === "Organization"
    ? `https://github.com/organizations/${i.account}/settings/installations/${i.id}`
    : `https://github.com/settings/installations/${i.id}`
}

/** What to tell a worker whose read of `owner/repo` came back not found, given where the App is installed.
 *  Undefined when the App can see every repository of that owner: then the repo really is missing (or an
 *  SSO gate hides it), and the install is not the answer. */
export function githubAppInstallHint(owner: string, repo: string, installations: GithubAppInstallation[]): string | undefined {
  const installation = installations.find((i) => i.account.toLowerCase() === owner.toLowerCase())
  if (!installation) {
    return `Frizz's GitHub App is not installed on ${owner}, so its sign-in cannot see ${owner}'s private repositories, and GitHub answers for those exactly as for a repository that does not exist. ` +
      `If ${owner}/${repo} is spelled right, installing the App is the human's act: hand them the step "Install Frizz's GitHub App on ${owner}" with the link ${FRIZZ_GITHUB_APP_INSTALL_URL} ` +
      `(pick ${owner}, then All repositories or just ${repo}), and register again once they have. Polling from a shell instead is the wrong fix.`
  }
  if (installation.selection === "selected") {
    return `Frizz's GitHub App is installed on ${owner} for selected repositories only, and GitHub answers for a repository outside that selection exactly as for one that does not exist. ` +
      `If ${owner}/${repo} is spelled right, adding it is the human's act: hand them the step "Give Frizz's GitHub App access to ${owner}/${repo}" with the link ${installationSettingsUrl(installation)} ` +
      `(Repository access, add ${repo}), and register again once they have. Polling from a shell instead is the wrong fix.`
  }
  return undefined
}

/** Where Frizz's App is installed, as its own sign-in sees it. Undefined when that cannot be asked: a
 *  pasted token that is not an App token (GitHub answers 403), signed out, or GitHub not answering. */
export async function listGithubAppInstallations(): Promise<GithubAppInstallation[] | undefined> {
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

/** The `appInstall` field a refused probe carries when the missing install explains it. One extra
 *  GitHub call, and only after a read already failed as not found. */
export async function appInstallField(owner: string, repo: string, reason: string): Promise<{ appInstall?: string }> {
  if (!readsAsRepoNotFound(reason)) return {}
  const installations = await listGithubAppInstallations()
  const hint = installations && githubAppInstallHint(owner, repo, installations)
  return hint ? { appInstall: hint } : {}
}
