import * as RadixDialog from "@radix-ui/react-dialog"
import { useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Composer } from "./components/Composer.tsx"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_SOLID, SheetKeyboardFooter } from "./components/MobileBottomSheet.tsx"
import { PhoneProfileSelector } from "./components/MobileModelSheet.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import { initFont } from "./lib/font.ts"
import type { ProfileGridGroup, ProfileGridSelection } from "./lib/profileGrid.ts"
import { useKeyboardPanGuard } from "./lib/touchPanGuard.ts"
import "./styles.css"

// A THREAD'S PHONE REPLY BAR, alone: the real <Composer> in its "bar" layout at the bottom of a fixed,
// full-height thread page, with the real model chip in its toolbar — the shape ThreadComposerBox gives it
// in every one of a thread's surfaces, without a board, a thread or a server behind it. For the attach tray
// (phoneAttachTray.e2e.test.ts) and its screenshots. `/attach` answers after `?attachDelay=` ms (400 by
// default), so the tray's "Uploading…" can be seen; `/local-image` paints a small solid PNG.
initFont()
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVR42mNk+M/wn4EIwDiqEF3hKAUAxvcH/eKt6jkAAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
)
// `?messages=1`: a short thread, whose transcript has room to spare under its last message.
const MESSAGES = Number(new URL(location.href).searchParams.get("messages") ?? 12)
const attachDelay = Number(new URL(location.href).searchParams.get("attachDelay") ?? 400)
const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin)
  if (url.pathname === "/_frizz/local-image") return new Response(PNG, { headers: { "content-type": "image/png" } })
  // A large file goes up in pieces (lib/attachmentUpload.ts): each piece is taken, and the commit names the file.
  if (url.pathname === "/_frizz/attach/piece") return new Response(JSON.stringify({ piece: 0 }), { headers: { "content-type": "application/json" } })
  if (url.pathname === "/_frizz/attach" || url.pathname === "/_frizz/attach/commit") {
    // A file goes up as its own bytes with its name in the query (lib/attachmentUpload.ts); a commit is JSON.
    const { name } = url.searchParams.has("name")
      ? { name: url.searchParams.get("name") ?? undefined }
      : (JSON.parse(String(init?.body ?? "{}")) as { name?: string })
    await new Promise((resolve) => setTimeout(resolve, attachDelay))
    return new Response(JSON.stringify({ path: `/tmp/frizz-att/${name ?? "file"}` }), { headers: { "content-type": "application/json" } })
  }
  if (url.pathname.startsWith("/_frizz/rpc/")) return new Response(JSON.stringify({ result: {} }), { headers: { "content-type": "application/json" } })
  return nativeFetch(input, init)
}

const GROUPS: ProfileGridGroup[] = [{
  id: "claude",
  label: "Claude",
  options: [{ model: "opus", label: "Opus 5.5", edition: "5.5", efforts: ["low", "medium", "high"], defaultEffort: "high" }],
}]

const sends: { text: string; interrupt: boolean }[] = []
;(window as unknown as { sends: typeof sends }).sends = sends

function Bar() {
  useKeyboardPanGuard()
  const [value, setValue] = useState("")
  const [profile, setProfile] = useState<ProfileGridSelection>({ provider: "claude", model: "opus", effort: "high" })
  return (
    <div data-fixture-thread-page className="fixed inset-0 flex flex-col bg-bg text-fg">
      <header className="flex min-h-[56px] shrink-0 items-center border-b border-border px-4 text-[15px] font-semibold">Fix the flaky upload</header>
      {/* As a thread's column is (ChatView): a clipped column, the transcript that follows the prompt, the dock. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-clip">
      <div ref={tailFollow} data-fixture-transcript data-composer-follower className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[15px] leading-[22px] text-fg/85">
        {/* A link in the transcript: a tap on it under the attach tray still follows it, as it would under the keyboard. */}
        <p className="mb-3">The failing run is <a data-fixture-transcript-link href="#run-4821" className="text-accent underline">run 4821</a>.</p>
        {Array.from({ length: MESSAGES }, (_, i) => <p key={i} className="mb-3">Message {i + 1} of the transcript, long enough to wrap onto a second line at a phone's width.</p>)}
      </div>
      <div data-thread-composer-box="fixture" data-phone-thread-bar="" data-composer-dock className="relative z-10 bg-bg">
        <Composer
          surface="chatComposer"
          value={value}
          onChange={setValue}
          onSubmit={() => {
            sends.push({ text: value, interrupt: false })
            setValue("")
          }}
          placeholder="Reply…"
          phone={{
            layout: "bar",
            // What a thread passes while its turn can be interrupted (ThreadComposerBox `send(true)`): this
            // render's words, sent now. Every send is recorded for phoneSendLongPress.e2e.test.ts.
            onLongPressSend: () => {
              sends.push({ text: value, interrupt: true })
              setValue("")
            },
            tools: <PhoneProfileSelector groups={GROUPS} value={profile} onValueChange={setProfile} ariaLabel="Model" />,
          }}
        />
      </div>
      </div>
    </div>
  )
}

// The transcript's tail-follow, as ChatView's: a transcript read at its end stays at its end when its box
// changes size.
function tailFollow(el: HTMLDivElement | null) {
  if (!el) return
  let atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= 2
  el.addEventListener("scroll", () => { atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= 2 })
  new ResizeObserver(() => { if (atEnd) el.scrollTop = el.scrollHeight }).observe(el)
}

const over = new URL(location.href).searchParams.get("over")
const ROWS = Number(new URL(location.href).searchParams.get("rows") ?? 1)
const FIELD_ROWS = Number(new URL(location.href).searchParams.get("fieldRows") ?? 3)
const LIST_AT = Number(new URL(location.href).searchParams.get("listAt") ?? 0)
// The buttons drawn inside the sheet's body, under the field, as the comment sheet draws them (TranscriptComments).
const INNER_FOOTER = new URL(location.href).searchParams.has("inner")
// No buttons at all, as the ⋯ sheet's Labels, Custom snooze and Goal pages have none under their fields.
const NO_FOOTER = new URL(location.href).searchParams.has("bare")

function OverList() {
  // The layer opens once the list stands where the reader left it, as a tap on one of its rows would open it.
  const [open, setOpen] = useState(false)
  useEffect(() => {
    window.scrollTo(0, LIST_AT)
    setOpen(true)
  }, [])
  const footer = <SheetKeyboardFooter><button type="button" data-sheet-act className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} flex-1`}>Add comment</button></SheetKeyboardFooter>
  return (
    <>
      <main className="bg-bg text-fg">
        {Array.from({ length: 60 }, (_, i) => <p key={i} className="border-b border-border px-4 py-4">Thread {i + 1} in the list behind</p>)}
      </main>
      {open && (over === "sheet" ? (
        <MobileBottomSheet
          title="Comment"
          scrollKey="comment"
          onRequestClose={() => false}
          footer={INNER_FOOTER || NO_FOOTER ? undefined : footer}
        >
          <div className="px-[18px]">
            {Array.from({ length: ROWS }, (_, i) => <p key={i} className="mb-3">Line {i + 1} of what is commented on.</p>)}
            <textarea aria-label="Comment" rows={FIELD_ROWS} placeholder="Comment…" className="w-full rounded-[12px] border border-border bg-bg p-3 text-[16px]" />
          </div>
          {INNER_FOOTER && footer}
        </MobileBottomSheet>
      ) : (
        <RadixDialog.Root open modal>
          <RadixDialog.Portal>
            <RadixDialog.Overlay className="fixed inset-0 bg-black/40" />
            <RadixDialog.Content aria-describedby={undefined} onOpenAutoFocus={(event) => event.preventDefault()}>
              <RadixDialog.Title className="sr-only">Fix the flaky upload</RadixDialog.Title>
              <Bar />
            </RadixDialog.Content>
          </RadixDialog.Portal>
        </RadixDialog.Root>
      ))}
    </>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TooltipProvider>
      {over ? <OverList /> : <Bar />}
    </TooltipProvider>
  </QueryClientProvider>,
)
