// Whether a repository Frizz's GitHub sign-in could not find is explained by its GitHub App not being
// installed there (github-app-install.ts). The installations listed are the shape GitHub returned on
// 2026-12-03 for the operator's own sign-in.
import { test } from "node:test"
import assert from "node:assert/strict"
import { FRIZZ_GITHUB_APP_INSTALL_URL } from "@frizz/shared"
import { githubAppInstallGap, githubAppInstallHint, readsAsRepoNotFound, type GithubAppInstallation } from "./github-app-install.ts"

const installed: GithubAppInstallation[] = [
  { account: "colinhacks", accountType: "User", selection: "all", id: 178759627 },
  { account: "reylosql", accountType: "Organization", selection: "all", id: 182843662 },
]

test("a repo GitHub could not find counts as hidden; a missing issue or PR number in a found repo does not", () => {
  assert.equal(readsAsRepoNotFound("GraphQL: Could not resolve to a Repository with the name 'octocat/private-app'. (repository)"), true)
  assert.equal(readsAsRepoNotFound("gh: Not Found (HTTP 404)"), true)
  assert.equal(readsAsRepoNotFound("GraphQL: Could not resolve to an Issue with the number of 7. (repository.issue)"), false)
  assert.equal(readsAsRepoNotFound("`gh` did not answer within 15s"), false)
})

test("an owner the App is not installed on is a gap whose fix is the install page", () => {
  assert.deepEqual(githubAppInstallGap("octocat", installed), { owner: "octocat", selection: "none", url: FRIZZ_GITHUB_APP_INSTALL_URL })
  assert.ok(githubAppInstallHint("private-app", { owner: "octocat", selection: "none", url: FRIZZ_GITHUB_APP_INSTALL_URL }).includes(FRIZZ_GITHUB_APP_INSTALL_URL))
})

test("the owner matches case-insensitively, and an install on all repositories is no gap", () => {
  assert.equal(githubAppInstallGap("ColinHacks", installed), undefined)
})

test("an install on selected repositories is a gap whose fix is that installation's settings, by account type", () => {
  assert.deepEqual(githubAppInstallGap("octocat", [{ account: "octocat", accountType: "User", selection: "selected", id: 42 }]),
    { owner: "octocat", selection: "selected", url: "https://github.com/settings/installations/42" })
  assert.equal(githubAppInstallGap("reylosql", [{ account: "reylosql", accountType: "Organization", selection: "selected", id: 7 }])?.url,
    "https://github.com/organizations/reylosql/settings/installations/7")
})
