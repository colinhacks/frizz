import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, Copy } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { GithubAccount } from "@frizz/shared"
import { useRpc } from "../lib/projectScope.tsx"
import { copyTextToClipboard } from "../lib/clipboard.ts"
import { SETTINGS_DESCRIPTION } from "../lib/settingsHelp.ts"
import { SettingsAction, SettingsRow } from "./SettingsParts.tsx"
import { ExternalMark } from "./ui/ExternalMark.tsx"
import { Bone, useSkeletonReveal } from "./Skeleton.tsx"

// Settings → Account → GitHub: FRIZZ'S OWN read-only GitHub sign-in (server: github-credential.ts), the one the
// PR and issue watchers, the GitHub cards and the issue picker read with. It replaced the operator's
// `gh` sign-in on 2026-11-04, which the server no longer reads at all.
//
// Signing in is GitHub's device flow: the server asks for a code, this row shows it, the person enters
// it at github.com/login/device, and the server polls GitHub until they have. The row polls the server
// meanwhile, and only then, so a signed-in Settings costs one read per open.
//
// `autoStart` is the GitHub picker's sign-in (GithubSignInSheet.tsx): someone who clicked the GitHub button
// asked for this, so the code appears at once. Settings keeps its button, because opening Settings asks for
// nothing. Once per mount, and never over a sign-in that failed, so a failure stays readable.

const BUTTON = "button-outline shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-[12px] text-fg outline-none transition-colors hover:bg-panel-2 disabled:opacity-45"

export const GITHUB_ACCOUNT_KEY = ["githubAccount"] as const

/** The sign-in's state and its three moves, for this row and the picker's sheet (GithubSignInSheet.tsx). */
export function useGithubSignIn({ autoStart = false }: { autoStart?: boolean } = {}) {
  const api = useRpc()
  const queryClient = useQueryClient()
  const account = useQuery({
    queryKey: GITHUB_ACCOUNT_KEY,
    queryFn: () => api.githubAccount(),
    refetchInterval: (query) => (query.state.data?.signIn.phase === "pending" ? 2000 : false),
  })
  const settle = (next: GithubAccount) => {
    queryClient.setQueryData(GITHUB_ACCOUNT_KEY, next)
    // The prompt box's GitHub door reads its own status query; a sign-in or out changes its answer.
    void queryClient.invalidateQueries({ predicate: (q) => q.queryKey.includes("githubStatus") })
  }
  const start = useMutation({ mutationFn: () => api.githubSignInStart({}), onSuccess: settle })
  const cancel = useMutation({ mutationFn: () => api.githubSignInCancel({}), onSuccess: settle })
  const signOut = useMutation({ mutationFn: () => api.githubSignOut({}), onSuccess: settle })

  const data = account.data
  // A device-flow sign-in finishes on GitHub's side, with no mutation here to settle: this poll is how the
  // page learns, and the prompt box's GitHub door and the picker's sign-in must hear it too.
  const signedIn = data?.signedIn
  useEffect(() => {
    if (signedIn) void queryClient.invalidateQueries({ predicate: (q) => q.queryKey.includes("githubStatus") })
  }, [signedIn, queryClient])
  const autoStarted = useRef(false)
  useEffect(() => {
    if (!autoStart || autoStarted.current || !data) return
    // Decided once, on the first answer: reopened over a code already showing, Cancel must not start another.
    autoStarted.current = true
    if (!data.signedIn && data.appRegistered && data.signIn.phase === "idle") start.mutate()
  }, [autoStart, data, start])
  const startError = start.error instanceof Error ? start.error.message : null
  return { account, start, cancel, signOut, startError, autoStarted: autoStarted.current }
}

export function useCopyCode(code: string) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await copyTextToClipboard(code)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return { copied, copy }
}

/**
 * Settings → Account → GitHub, as a settings row (SettingsParts.tsx): the account and its verb, with the
 * device code under it while a sign-in waits on GitHub. The same row on the phone's sheet and in the
 * desktop drawer; `phone` sets only its scale.
 */
export function GithubAccountRow({ phone }: { phone: boolean }) {
  const { account, start, cancel, signOut, startError } = useGithubSignIn()
  const data = account.data
  if (!data) {
    return <SettingsRow phone={phone} setting="github" label="GitHub" description={account.isError ? "Couldn't read the GitHub sign-in" : <AccountLineSkeleton />} />
  }

  if (data.signedIn) {
    if (data.source === "env") {
      return <SettingsRow phone={phone} setting="github" leading={<GithubMark phone={phone} />} label="GitHub" description={<>Using <code>FRIZZ_GITHUB_TOKEN</code> from the server's environment</>} />
    }
    // The account's own name, as GitHub writes it (no "@", which is a mention, not a name), and the whole
    // row opens that account on GitHub. Sign out keeps its own press.
    return (
      <SettingsRow
        phone={phone}
        setting="github"
        leading={<GithubMark phone={phone} />}
        href={data.login ? `https://github.com/${encodeURIComponent(data.login)}` : undefined}
        hrefLabel={data.login ? `Open ${data.login} on GitHub` : undefined}
        label={data.login ? <span className="flex min-w-0 items-baseline gap-1"><span className="truncate">{data.login}</span><ExternalMark size={0.85} className="text-muted" /></span> : "GitHub"}
        description={phone ? "GitHub · read-only" : SETTINGS_DESCRIPTION.github}
        control={<SettingsAction phone={phone} disabled={signOut.isPending} onClick={() => signOut.mutate()}>Sign out</SettingsAction>}
      />
    )
  }

  const problem = data.problem
    ? `The sign-in stopped working. ${data.problem}`
    : data.signIn.phase === "failed" ? `Sign-in failed: ${data.signIn.message}` : startError
  return (
    <>
      <SettingsRow
        phone={phone}
        setting="github"
        leading={<GithubMark phone={phone} />}
        label="GitHub"
        description={
          problem ? <span className="text-danger">{problem}</span>
            : data.appRegistered ? SETTINGS_DESCRIPTION.githubSignedOut
            : <>This build has no Frizz GitHub App to sign in with, so set <code>FRIZZ_GITHUB_TOKEN</code> to a read-only token in the server's environment</>
        }
        control={data.appRegistered && data.signIn.phase !== "pending" ? (
          <SettingsAction phone={phone} primary disabled={start.isPending} onClick={() => start.mutate()}>
            {problem ? "Sign in again" : "Sign in"}
          </SettingsAction>
        ) : undefined}
      />
      {data.signIn.phase === "pending" ? (
        <DeviceCode code={data.signIn.userCode} url={data.signIn.verificationUri} onCancel={() => cancel.mutate()} />
      ) : null}
    </>
  )
}

function GithubMark({ phone }: { phone: boolean }) {
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel-2 text-fg ${phone ? "size-[30px]" : "size-7"}`}>
      <svg width={phone ? 16 : 14} height={phone ? 16 : 14} viewBox="0 0 16 16" fill="currentColor">
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8" />
      </svg>
    </span>
  )
}

function DeviceCode({ code, url, onCancel }: { code: string; url: string; onCancel: () => void }) {
  const { copied, copy } = useCopyCode(code)
  return (
    <div data-github-device-code className="flex flex-col gap-2.5 px-[14px] py-3">
      <span className="text-[12.5px] text-muted">Enter this code on GitHub to sign Frizz in:</span>
      <div className="flex items-center gap-2">
        <span className="font-mono text-[20px] font-semibold tracking-[0.08em] text-fg">{code}</span>
        <button type="button" aria-label="Copy the code" onClick={copy} className="inline-flex size-7 items-center justify-center rounded-md text-muted outline-none hover:bg-panel-2 hover:text-fg">
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          onClick={() => { void copy() }}
          className={`${BUTTON} no-underline`}
        >
          Copy code and open GitHub
        </a>
        <button type="button" onClick={onCancel} className={`${BUTTON} text-muted`}>Cancel</button>
        <span className="ml-auto whitespace-nowrap text-[12px] text-muted">Waiting for GitHub…</span>
      </div>
    </div>
  )
}

// THE ACCOUNT'S LINE ON ITS WAY: a bone on the description's line, which a placeholder shows only past its
// first 250ms (AGENTS.md § Loading states). It read "Loading…", which the local read replaced three frames
// after Settings opened.
const ACCOUNT_LOADER_LABEL = "Loading the GitHub sign-in"

function AccountLineSkeleton() {
  const reveal = useSkeletonReveal(ACCOUNT_LOADER_LABEL)
  return (
    <span role="status" aria-label={ACCOUNT_LOADER_LABEL} className="skeleton-reveal flex h-[1lh] items-center" style={reveal}>
      <Bone className="h-2 w-40 max-w-full rounded-full" />
    </span>
  )
}
