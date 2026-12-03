// What a worker is told when Frizz's GitHub sign-in cannot see a repository because its GitHub App is not
// installed there (github-app-install.ts). The installations listed are the shape GitHub returned on
// 2026-12-03 for the operator's own sign-in, before and after installing the App on their account.
import { test } from "node:test"
import assert from "node:assert/strict"
import { FRIZZ_GITHUB_APP_INSTALL_URL, githubAppInstallHint, readsAsRepoNotFound, type GithubAppInstallation } from "./github-app-install.ts"

const before: GithubAppInstallation[] = [
  { account: "colinhacks", accountType: "User", selection: "all", id: 178759627 },
  { account: "reylosql", accountType: "Organization", selection: "all", id: 182843662 },
]

test("a repo gh could not find counts as hidden; a missing issue or PR number in a found repo does not", () => {
  assert.equal(readsAsRepoNotFound("GraphQL: Could not resolve to a Repository with the name 'mrlubos/rateful'. (repository)"), true)
  assert.equal(readsAsRepoNotFound("gh: Not Found (HTTP 404)"), true)
  assert.equal(readsAsRepoNotFound("GraphQL: Could not resolve to an Issue with the number of 7. (repository.issue)"), false)
  assert.equal(readsAsRepoNotFound("`gh` did not answer within 15s"), false)
})

test("an owner the App is not installed on gets the install link as a step for the human", () => {
  const hint = githubAppInstallHint("mrlubos", "rateful", before)
  assert.ok(hint)
  assert.match(hint, /Frizz's GitHub App is not installed on mrlubos/)
  assert.ok(hint.includes(FRIZZ_GITHUB_APP_INSTALL_URL))
  assert.match(hint, /register again once they have/)
})

test("the owner matches case-insensitively, and an install on all repositories is no explanation", () => {
  assert.equal(githubAppInstallHint("ColinHacks", "frizz", before), undefined)
})

test("an install on selected repositories links that installation's settings, by account type", () => {
  const user = githubAppInstallHint("mrlubos", "rateful", [{ account: "mrlubos", accountType: "User", selection: "selected", id: 42 }])
  assert.ok(user?.includes("https://github.com/settings/installations/42"))
  assert.match(user ?? "", /for selected repositories only/)
  const org = githubAppInstallHint("reylosql", "reylo", [{ account: "reylosql", accountType: "Organization", selection: "selected", id: 7 }])
  assert.ok(org?.includes("https://github.com/organizations/reylosql/settings/installations/7"))
})
