import * as RadixDialog from "@radix-ui/react-dialog"
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpRight, Copy, Check } from "lucide-react"
import type { AccountBackend, AccountLoginStatus, AccountLogoutResult, AuthSnapshot } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { PendingLabel } from "./ui/PendingLabel.tsx"
import { showToast } from "../store.ts"
import { copyTextToClipboard } from "../lib/clipboard.ts"
import { SIGN_IN_COMMAND, CLAUDE_CODE_FIELD, CODEX_SIGN_IN_HINT, PROVIDER_LABEL, codexListenerReachable } from "../lib/signIn.ts"
import { isLoopbackUrl } from "../lib/mobileThread.ts"
import { Z_DIALOG_OVER_DIALOG } from "../lib/layers.ts"
import { handleDialogEscape } from "../lib/selectOverlay.ts"
import { keepMovedFocus, releaseFocusFrom, useDialogPhase } from "../lib/sheetMotion.tsx"

// The two gates' shell: a frosted scrim over whatever they opened from (New thread, a drawer), and a panel
// that comes and goes as every dialog does (lib/sheetMotion useDialogPhase). Each owner draws its gate by
// a flag inside a <SheetPresence>.
function GateDialog({ onOpenChange, className, focusPanel, children }: {
  onOpenChange: (open: boolean) => void
  className: string
  /** Open with the panel focused rather than its first control: a field there would pop a phone's keyboard over the card. */
  focusPanel?: boolean
  children: ReactNode
}) {
  const { phase, drawn, onTransitionEnd } = useDialogPhase()
  const contentRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<Element | null>(null)
  useEffect(() => {
    if (phase === "leaving") releaseFocusFrom(contentRef.current, openerRef.current)
  }, [phase])
  if (!drawn) return null
  return (
    <RadixDialog.Root open={phase !== "leaving"} onOpenChange={onOpenChange}>
      <RadixDialog.Portal forceMount>
        <RadixDialog.Overlay data-sheet-phase={phase} className={`dialog-scrim fixed inset-0 ${Z_DIALOG_OVER_DIALOG} bg-scrim-30 backdrop-blur-md backdrop-saturate-150`} />
        <RadixDialog.Content
          ref={contentRef}
          data-sheet-phase={phase}
          onTransitionEnd={onTransitionEnd}
          aria-modal="true"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            openerRef.current = document.activeElement
            if (focusPanel) {
              event.preventDefault()
              contentRef.current?.focus()
            }
          }}
          onCloseAutoFocus={keepMovedFocus}
          // Escape closes this modal and not the new-thread page or drawer it opened over. Leaving, it is
          // for what is under it.
          onEscapeKeyDown={(event) => (phase === "leaving" ? event.preventDefault() : handleDialogEscape(event))}
          className={`dialog-panel fixed left-1/2 top-1/2 ${Z_DIALOG_OVER_DIALOG} -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-panel p-5 shadow-2xl shadow-shadow-ink/50 outline-none ${className}`}
        >
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

// The sign-in gate modal. Shown when a dispatch targets a signed-out provider or the runtime 401
// classifier flags a rejected credential (and on `/login`). It runs the provider's own sign-in on the
// machine, over pipes (server backend/account-login.ts), and draws it as a link to the provider's page and
// what that page needs: a box for the code Claude's page shows, the device code Codex hands out when the
// card is open anywhere but the machine, or nothing for Codex on the machine, whose page finishes by
// itself (lib/signIn.ts). That is the path that works from a phone, where "run this in a terminal on the
// machine" is a dead end and an agent cannot help because the signed-out agent is what is broken. The
// command stays beneath it, copyable, for anyone who would rather use their own terminal, with Retry to
// re-read the credential.
//
// No terminal is drawn. This card embedded `claude auth login` in an xterm.js pane over /term until
// 2026-09-24, and then showed only the command (#42); the server now reads the two facts the card needs
// out of the CLI and writes the one thing a person types into it.
//
// The sign-in starts when the card opens, so the link is ready by the time anyone reaches for it; closing
// the card ends it. Fails open: the gate only ever reaches here on a positive "signed-out".
export function SignInModal({
  backend,
  onClose,
  onAuthed,
  onUseOpenCode,
}: {
  backend: AccountBackend
  onClose: () => void
  onAuthed: () => void
  /** Given when OpenCode is installed and this thread has not started, so it can still change agent. */
  onUseOpenCode?: () => void
}) {
  const queryClient = useQueryClient()
  const [copied, setCopied] = useState<"command" | "code" | null>(null)
  const [pasted, setPasted] = useState("")
  const [refusal, setRefusal] = useState<string | null>(null)
  const [attemptId, setAttemptId] = useState<string | null>(null)
  const command = SIGN_IN_COMMAND[backend]
  const label = PROVIDER_LABEL[backend]
  const field = useRef<HTMLInputElement>(null)
  // Codex's page ends on its listener on the machine's 127.0.0.1, so it finishes by itself only in a
  // browser that reaches that listener; any other browser gets a device code. A page on an address other
  // than loopback is on another device, so it asks for the code at once. A page on loopback usually is the
  // machine's own browser, but SSH port forwarding puts a remote Frizz there too, so the card starts the
  // browser flow and knocks on the listener its address names before showing the link ("knock", below).
  const [codexFlow, setCodexFlow] = useState<"knock" | "browser" | "device">(() => (isLoopbackUrl(window.location.href) ? "knock" : "device"))
  const flow: "code" | "browser" | "device" = backend === "claude" ? "code" : codexFlow === "device" ? "device" : "browser"

  async function copy(which: "command" | "code", text: string, quiet = false) {
    try {
      await copyTextToClipboard(text)
      setCopied(which)
      window.setTimeout(() => setCopied((current) => (current === which ? null : current)), 1500)
    } catch {
      if (!quiet) showToast(`Couldn't copy — select the ${which} and copy it manually`, { duration: 6000 })
    }
  }

  // Re-read the live credential state. On success we prime the cached authStatus so the composer's own
  // gate sees the fresh value too, then either proceed (authed / unknown → fail open) or nudge again.
  // `fresh`: the server remembers the Claude CLI's verdict between polls, and this is the one caller
  // who knows it may have just changed. The card's own sign-in ends here too, once it succeeds.
  const recheck = useMutation({
    mutationFn: (_trigger: "retry" | "signed-in") => rpc.authStatus({ fresh: true }),
    onSuccess: (snap: AuthSnapshot, trigger) => {
      queryClient.setQueryData(["authStatus"], snap)
      if (snap[backend] === "signed-out") {
        showToast(trigger === "retry" ? `Still signed out of ${label} — sign in, then retry` : `${label} said the sign-in finished, but no sign-in was found`, { duration: 6000 })
        return
      }
      if (trigger === "signed-in") showToast(`Signed in to ${label}`)
      onAuthed()
    },
    onError: () => onAuthed(), // read failed → fail open rather than trap the user
  })

  const start = useMutation({
    mutationFn: (deviceCode: boolean) => rpc.accountLoginStart(deviceCode ? { backend, deviceCode: true } : { backend }),
    onMutate: () => { setRefusal(null); setPasted("") },
    onSuccess: (status) => {
      queryClient.setQueryData(["accountLogin", status.attemptId], status)
      setAttemptId(status.attemptId)
    },
  })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { start.mutate(flow === "device") }, [backend])

  // The attempt's state, read while it is live. Every tab on the card reads the same attempt, so a
  // sign-in finished in one closes the card in all of them.
  const status = useQuery({
    queryKey: ["accountLogin", attemptId],
    queryFn: () => rpc.accountLoginStatus({ attemptId: attemptId! }),
    enabled: attemptId !== null,
    refetchInterval: (query) => {
      const phase = query.state.data?.phase
      return phase === "succeeded" || phase === "failed" || query.state.data === null ? false : 1000
    },
  })
  const login: AccountLoginStatus | null | undefined = attemptId === null ? undefined : status.data
  const phase = login === null ? "failed" : login?.phase ?? "starting"

  const settledRef = useRef<string | null>(null)
  useEffect(() => {
    if (phase !== "succeeded" || !attemptId || settledRef.current === attemptId) return
    settledRef.current = attemptId
    recheck.mutate("signed-in")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, attemptId])

  // Leaving the card (Cancel, Escape, the thread or page going away) ends a sign-in still in flight, so
  // no CLI outlives the card waiting on a code nobody will paste. Refs, so the cleanup sees the last values.
  // The server counts the cards holding an attempt, so each card lets go once, and a tab that closes lets
  // go too: React unmounts nothing then, so `pagehide` sends it, kept alive past the page. A page the
  // browser keeps for Back (`persisted`) still holds it.
  const live = useRef<{ attemptId: string | null; phase: string; released: string | null }>({ attemptId: null, phase, released: null })
  live.current = { ...live.current, attemptId, phase }
  useEffect(() => {
    const release = (keepalive: boolean) => {
      const { attemptId: id, phase: last, released } = live.current
      if (!id || released === id || last === "succeeded" || last === "failed") return
      live.current.released = id
      void rpc.accountLoginCancel({ attemptId: id }, { keepalive }).catch(() => {})
    }
    const onPageHide = (event: PageTransitionEvent) => { if (!event.persisted) release(true) }
    window.addEventListener("pagehide", onPageHide)
    return () => {
      window.removeEventListener("pagehide", onPageHide)
      release(false)
    }
  }, [])

  // The knock: once Codex's browser flow has an address, ask this browser whether it reaches the listener
  // the address redirects to. It does: the page finishes by itself. It doesn't: let go of that sign-in and
  // take a device code instead, with the card showing the code's slot meanwhile.
  const knockUrl = backend === "codex" && codexFlow === "knock" && login?.phase === "waiting" ? login.url : undefined
  useEffect(() => {
    if (!knockUrl || !attemptId) return
    let stale = false
    void codexListenerReachable(knockUrl).then((reached) => {
      if (stale) return
      if (reached) return setCodexFlow("browser")
      live.current.released = attemptId
      void rpc.accountLoginCancel({ attemptId }).catch(() => {})
      setAttemptId(null)
      setCodexFlow("device")
      start.mutate(true)
    })
    return () => { stale = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [knockUrl, attemptId])

  const submit = useMutation({
    mutationFn: (value: string) => rpc.accountLoginSubmit({ attemptId: attemptId!, value }),
    onMutate: () => setRefusal(null),
    onSuccess: (result) => {
      if (result.status) queryClient.setQueryData(["accountLogin", result.status.attemptId], result.status)
      else queryClient.setQueryData(["accountLogin", attemptId], null)
      if (result.error) {
        setRefusal(result.error)
        field.current?.focus()
      }
    },
    onError: (error) => setRefusal((error as Error).message),
  })

  // Grayed while the knock decides which page it is.
  const url = login?.url && /^https:\/\//.test(login.url) && !(backend === "codex" && codexFlow === "knock") ? login.url : undefined
  const userCode = flow === "device" ? login?.userCode : undefined
  const busy = phase === "verifying" || submit.isPending || (phase === "succeeded" && recheck.isPending)
  const ended = phase === "failed"
  // One line under the box or code, in one place whatever it says: the provider's refusal, why the
  // sign-in ended, or the hint for what the page needs.
  const problem = start.isError
    ? `Couldn't start the sign-in: ${(start.error as Error).message.slice(0, 160)}`
    : ended
      ? login?.detail ?? "This sign-in ended."
      : refusal ?? (phase === "waiting" ? login?.detail : undefined)

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!pasted.trim()) { field.current?.focus(); return }
    if (phase === "waiting" && !busy) submit.mutate(pasted)
  }

  return (
    <GateDialog onOpenChange={(open) => { if (!open) onClose() }} className="w-[440px] max-w-[92vw]" focusPanel>
      <RadixDialog.Title className="mb-1 text-[14px] font-medium">Signed out of {label}</RadixDialog.Title>

      <p className="mb-4 text-[12.5px] leading-relaxed text-muted">
        Frizz can't start a {label} thread until you're signed in.
      </p>

      {/* The link is drawn from the first frame and grayed until the provider hands out its address, so
          nothing moves when it arrives (AGENTS.md § Controls stay put). */}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        aria-disabled={url ? undefined : true}
        onClick={(event) => {
          if (!url) event.preventDefault()
          else if (flow === "code") field.current?.focus()
          // The page asks for the code next, so it is on the clipboard by the time it does.
          else if (userCode) void copy("code", userCode, true)
        }}
        className={`button-outline ${flow === "browser" ? "mb-1.5" : "mb-3"} flex items-center justify-center rounded-md px-3 py-1.5 text-[12.5px] font-medium text-fg no-underline outline-none transition-colors phone:min-h-[44px] phone:text-[14px] ${url ? "hover:bg-panel-2" : "pointer-events-none opacity-50"}`}
      >
        {/* The arrow's ink is centered in its viewBox, so a 1em box set on the baseline and moved down by
            half an em less half a cap lands its ink on the cap band at any size, with nothing measured to
            keep (AGENTS.md § optical spacing): residual 0.00px at 12.5px and 14px. The box paints 5.2 of its
            12.5px, so the right margin takes back most of the empty side and the word-and-arrow pair is
            centered by its ink; the gap to the word reads as the word spaces beside it (5.8px of geometry at 12.5px). Measured in sans, 2026-12-13. */}
        <span className="inline-flex items-baseline">
          Open the {label} sign-in page
          <ArrowUpRight aria-hidden strokeWidth={2.2} className="ml-[0.12em] -mr-[0.23em] size-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]" />
        </span>
      </a>

      {flow === "device" && (
        // Drawn from the first frame like the link, grayed until Codex hands out the code.
        <CopyRow
          value={userCode}
          placeholder="····-·····"
          label="Copy code"
          copied={copied === "code"}
          onCopy={() => userCode && void copy("code", userCode)}
          className="mb-1.5"
          codeClassName="text-[15px] tracking-[0.08em]"
          // The 15px code's capitals center 0.44px above the 14px icon's ink (sans page, mono code; desktop
          // and phone alike, 2026-12-13), and an icon moves by fractions where text snaps to whole pixels.
          iconClassName="-translate-y-[0.5px]"
        />
      )}

      {flow === "code" && (
        <form onSubmit={onSubmit} className="mb-1.5 flex items-stretch gap-2">
          <input
            ref={field}
            value={pasted}
            onChange={(event) => { setPasted(event.target.value); setRefusal(null) }}
            placeholder={CLAUDE_CODE_FIELD.placeholder}
            aria-label={CLAUDE_CODE_FIELD.label}
            aria-invalid={problem ? true : undefined}
            // Read-only, not disabled, while a paste is checked: disabling it would drop the focus to the page.
            disabled={ended}
            readOnly={busy}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            inputMode="text"
            enterKeyHint="go"
            className={`min-w-0 flex-1 rounded-md border bg-bg px-2.5 py-1.5 font-mono-keep text-[12.5px] text-fg outline-none placeholder:font-sans placeholder:text-muted-50 focus-visible:ring-1 focus-visible:ring-focus-ink-60 disabled:opacity-60 phone:min-h-[44px] phone:text-[16px] ${problem && !ended ? "border-danger-fill/60" : "border-border-strong"}`}
          />
          <button
            type="submit"
            disabled={phase !== "waiting" || busy || !pasted.trim()}
            className="button-outline flex shrink-0 items-center gap-1.5 rounded-md bg-accent-fill px-3 py-1.5 text-[12.5px] font-medium text-accent-fg outline-none transition-opacity hover:opacity-90 disabled:opacity-60 phone:min-h-[44px] phone:text-[14px]"
          >
            <PendingLabel pending={busy}>Sign in</PendingLabel>
          </button>
        </form>
      )}
      <p aria-live="polite" className={`mb-4 text-[11.5px] leading-[1.45] [overflow-wrap:anywhere] phone:text-[12.5px] ${problem ? "text-danger" : "text-muted"}`}>
        {/* While a provider's CLI is still downloading, the line says so in place of the hint. */}
        {problem ?? (phase === "starting" ? login?.detail : undefined) ?? (flow === "code" ? CLAUDE_CODE_FIELD.hint : CODEX_SIGN_IN_HINT[flow])}
        {(ended || start.isError) && (
          <>
            {" "}
            <button type="button" onClick={() => start.mutate(flow === "device")} className="text-fg underline underline-offset-2 outline-none focus-visible:ring-1 focus-visible:ring-focus-ink-60">
              Start again
            </button>
          </>
        )}
      </p>

      <p className="mb-2 text-[12.5px] leading-relaxed text-muted">
        Or run this in a terminal on the machine running Frizz, then retry:
      </p>
      <CopyRow value={command} label="Copy command" copied={copied === "command"} onCopy={() => void copy("command", command)} className="mb-4" codeClassName="text-[12.5px]" />

      {onUseOpenCode && (
        <p className="mb-4 text-[12.5px] leading-relaxed text-muted">
          Or use OpenCode, which is installed here and needs no {label} account. Frizz's OpenCode support is experimental.
        </p>
      )}

      <div className="flex items-center justify-end gap-2">
        {onUseOpenCode && (
          <button
            type="button"
            onClick={onUseOpenCode}
            className="button-outline mr-auto rounded-md px-3 py-1.5 text-[12.5px] text-fg outline-none transition-colors hover:bg-panel-2"
          >
            Use OpenCode
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="button-outline rounded-md px-3 py-1.5 text-[12.5px] text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => recheck.mutate("retry")}
          disabled={recheck.isPending}
          className="button-outline flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] text-fg outline-none transition-colors hover:bg-panel-2 disabled:opacity-60"
        >
          <PendingLabel pending={recheck.isPending && recheck.variables === "retry"}>Retry</PendingLabel>
        </button>
      </div>
    </GateDialog>
  )
}

// A line of text to copy, with its copy button: the terminal command, and Codex's device code. Grayed,
// with `placeholder` in its place, until there is a value.
function CopyRow({ value, placeholder, label, copied, onCopy, className, codeClassName, iconClassName = "" }: {
  value: string | undefined
  placeholder?: string
  label: string
  copied: boolean
  onCopy: () => void
  className: string
  codeClassName: string
  iconClassName?: string
}) {
  return (
    <div className={`flex items-center gap-2 rounded-lg border border-border bg-panel-2 px-3 py-2 ${className}`}>
      <code aria-hidden={value ? undefined : true} className={`flex-1 select-all font-mono-keep ${value ? "text-fg" : "text-muted-50"} ${codeClassName}`}>{value ?? placeholder}</code>
      <button
        type="button"
        aria-label={label}
        disabled={!value}
        onClick={onCopy}
        className="icon-focus-outline flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted outline-none transition-colors hover:bg-hover-strong hover:text-fg disabled:pointer-events-none disabled:opacity-50"
      >
        {copied ? <Check size={14} strokeWidth={2} className={`text-success ${iconClassName}`} /> : <Copy size={14} strokeWidth={1.8} className={iconClassName} />}
      </button>
    </div>
  )
}

// Confirmation gate for the `/logout` alias. Sign-out is process-GLOBAL account state — it names the
// provider, warns that new turns will be blocked, and the server additionally refuses to race any
// live turn for that provider. Never auto-resumes, cancels, or rewrites a thread as a side effect.
export function LogoutConfirmModal({ backend, onClose }: { backend: AccountBackend; onClose: () => void }) {
  const queryClient = useQueryClient()
  const label = PROVIDER_LABEL[backend]
  const logout = useMutation({
    mutationFn: () => rpc.accountLogout({ backend }),
    onSuccess: (res: AccountLogoutResult) => {
      // Prime the cached credential snapshot with the post-attempt truth (also blocks the next
      // dispatch immediately, without waiting out the poll interval).
      queryClient.setQueryData(["authStatus"], (prev: AuthSnapshot | undefined) =>
        prev ? { ...prev, [backend]: res.auth } : prev)
      if (res.status === "done") showToast(`Signed out of ${label}`)
      else if (res.status === "blocked") showToast(
        `Not signed out — ${res.activeThreads} active ${label} thread${res.activeThreads === 1 ? "" : "s"}. Let them finish (or complete them) first.`,
        { duration: 7000 },
      )
      else showToast(`${label} sign-out failed: ${res.detail ?? "unknown error"}`, { duration: 7000 })
      onClose()
    },
    onError: (e) => {
      showToast(`${label} sign-out failed: ${(e as Error).message.slice(0, 80)}`, { duration: 7000 })
      onClose()
    },
  })
  return (
    <GateDialog onOpenChange={(open) => { if (!open && !logout.isPending) onClose() }} className="w-[420px] max-w-[86vw]">
      <RadixDialog.Title className="mb-1 text-[14px] font-medium">Sign out of {label}?</RadixDialog.Title>
      <p className="mb-4 text-[12.5px] leading-relaxed text-muted">
        {/* The CLI's own logout (account-actions.ts runProviderLogout), so it reaches past Frizz. */}
        Signs {label} out on this machine, including in your terminal, and blocks new threads until you
        sign in again. Running {label} threads are left untouched — sign-out is refused while any are active.
      </p>
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={logout.isPending}
          className="button-outline rounded-md px-3 py-1.5 text-[12.5px] text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg disabled:opacity-60"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => logout.mutate()}
          disabled={logout.isPending}
          className="button-outline flex items-center gap-1.5 rounded-md bg-danger-button/90 px-3 py-1.5 text-[12.5px] font-medium text-white outline-none transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          <PendingLabel pending={logout.isPending}>Sign out</PendingLabel>
        </button>
      </div>
    </GateDialog>
  )
}
