import assert from "node:assert/strict"
import test from "node:test"
import { isLinkDestination } from "./link-schemes.ts"

test("web, mail, System Settings and same-origin destinations are links", () => {
  for (const href of [
    "https://example.com/a",
    "http://localhost:5173",
    "mailto:dev@example.com",
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
    "X-Apple.SystemPreferences:com.apple.Displays-Settings.extension",
    "/thread/some-slug",
    "#top",
  ]) assert.equal(isLinkDestination(href), true, href)
})

test("every other scheme is refused, however the href spells it", () => {
  for (const href of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "\u0001javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/hosts",
    "vbscript:x",
    "ftp://example.com/a",
    // The scheme is allowed by its whole name, so neither its family nor a name built on it passes.
    "x-apple.other:anything",
    "x-apple.systempreferences.other:anything",
    "http://",
  ]) assert.equal(isLinkDestination(href), false, href)
})
