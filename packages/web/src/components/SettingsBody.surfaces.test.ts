import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { SettingsBody } from "./SettingsDrawer.tsx"
import { TooltipProvider } from "./Tooltip.tsx"

// ONE MAP, TWO SURFACES. The phone's sheet and the desktop's drawer draw one SettingsBody, so a row that
// one of them leaves out is a fork someone chose, and its reason is a comment at the fork. These are those
// forks. A new row that lands on one surface alone, or a fork that closes, fails here until this list
// says so, which puts the choice in front of the review instead of leaving the two to drift apart.
const PHONE_ONLY = [
  "connection", // the desktop's status row under the prompt box shows the connection
  "queue-show", // filters the phone board's Queue tab; the desktop cue steps through every waiting thread
  "snooze-length", // the desktop asks for a length on every snooze
  "version", // and so does the desktop's, with the version and its update
]
const DESKTOP_ONLY = [
  "dictation", // the phone's prompt box draws no microphone
  "local-file-links", // picks an app on the machine running Frizz, not the phone
  "project-rail", // the phone has no rail
  "questions-row", // the row opens the questions view in the pane, which a phone does not have
  "storage", // the desktop drawer has no pages, so it shows the one reading worth a glance; the phone's Connected row carries the same free space and opens a page with the rest
  "thread-width", // a phone is narrower than the narrowest width
]

function rows(phone: boolean): Set<string> {
  const html = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        createElement(
          TooltipProvider,
          null,
          createElement(SettingsBody, {
            phone,
            draft: null,
            update: () => {},
            perm: "default",
            onNotifications: () => {},
            onAllowNotifications: () => {},
            offerUpdate: true,
          }),
        ),
      ),
    ),
  )
  return new Set([...html.matchAll(/data-setting="([^"]+)"/g)].map((m) => m[1]!))
}

test("the phone and the desktop draw the same Settings rows, but for the forks listed here", () => {
  const phone = rows(true)
  const desktop = rows(false)
  assert.ok(phone.has("theme") && desktop.has("theme"), "the render reached the rows")
  assert.deepEqual([...phone].filter((row) => !desktop.has(row)).sort(), PHONE_ONLY)
  assert.deepEqual([...desktop].filter((row) => !phone.has(row)).sort(), DESKTOP_ONLY)
})
