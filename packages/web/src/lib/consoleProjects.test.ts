import assert from "node:assert/strict"
import test from "node:test"
import { store } from "../store.ts"
import { localFileUrl, setFileProjects } from "./consoleProjects.ts"
import { threadKey } from "./threadKey.ts"

// On the Console a file is asked of a project, and an HTML page wears that project's icon (server page-sandbox.ts).
test("on the Console, a file is its folder's project's, and one outside them all the open thread's", () => {
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname: "/console", origin: "http://frizz.test" } })
  const projectOf = (path: string) => /^\/_frizz\/([^/]+)\/local-file/.exec(localFileUrl(path))?.[1]
  setFileProjects([{ slug: "acme-web", path: "/w/acme-web" }, { slug: "billing", path: "/w/billing" }])
  const pane = store.paneSlug
  try {
    store.paneSlug = threadKey("billing", "invoices")
    assert.equal(projectOf("/w/acme-web/page.html"), "acme-web")
    assert.equal(projectOf("/tmp/page.html"), "billing")
    store.paneSlug = null
    assert.equal(projectOf("/tmp/page.html"), "acme-web", "with no thread open, any project can serve it")
  } finally {
    store.paneSlug = pane
    setFileProjects([])
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation)
    else Reflect.deleteProperty(globalThis, "location")
  }
})
