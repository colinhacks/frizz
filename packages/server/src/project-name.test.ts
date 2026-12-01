import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { detectProjectName, readmeTitle } from "./project-name.ts"

function project(folder: string, files: Record<string, string>): { dir: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), "frizz-project-name-"))
  const dir = join(root, folder)
  mkdirSync(dir)
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return { dir, done: () => rmSync(root, { recursive: true, force: true }) }
}

test("an HTML <h1> under a hero image names the project when it spells the folder", () => {
  // Hey API's own README, cut down: an image, then the heading.
  const p = project("hey-api", {
    "README.md": '<div align="center">\n  <img alt="Hey API" src="hero.png">\n  <h1>Hey API</h1>\n  <p><b>Turn API specs into code.</b></p>\n</div>\n',
    "package.json": JSON.stringify({ name: "hey-api-monorepo" }),
  })
  try {
    assert.equal(detectProjectName(p.dir), "Hey API")
  } finally {
    p.done()
  }
})

test("a heading wrapping an image and a line break reads as its text alone", () => {
  // Frizz's own README.
  const p = project("frizz", { "README.md": '<p align="center">\n  <h1 align="center"><img src="tile.png" alt="" width="104"><br/>Frizz</h1>\n</p>\n' })
  try {
    assert.equal(detectProjectName(p.dir), "Frizz")
  } finally {
    p.done()
  }
})

test("a heading that is not the project's own name is ignored", () => {
  for (const readme of ["# Getting started\n", "# My notes on hey-api\n", "# Overview\n\nhey-api is…\n"]) {
    const p = project("hey-api", { "README.md": readme })
    try {
      assert.equal(detectProjectName(p.dir), undefined, readme)
    } finally {
      p.done()
    }
  }
})

test("the heading may match the unscoped package name instead of the folder", () => {
  const p = project("checkout-2", { "README.md": "# Open API TS\n", "package.json": JSON.stringify({ name: "@hey-api/openapi-ts" }) })
  try {
    assert.equal(detectProjectName(p.dir), "Open API TS")
  } finally {
    p.done()
  }
})

test("a tagline after the name is dropped, however long it runs", () => {
  const short = project("nub", { "README.md": "# Nub — a faster Node toolchain\n" })
  const long = project("hey-api", { "README.md": "# Hey API — typed SDKs, schemas and clients generated from your OpenAPI spec\n" })
  try {
    assert.equal(detectProjectName(short.dir), "Nub")
    assert.equal(detectProjectName(long.dir), "Hey API")
  } finally {
    short.done()
    long.done()
  }
})

test("a README is read only as far as its head", () => {
  // The title sits past the 16 KB the detector reads, so it is never seen.
  const p = project("hey-api", { "README.md": `${"filler line\n".repeat(2000)}# Hey API\n` })
  try {
    assert.equal(detectProjectName(p.dir), undefined)
  } finally {
    p.done()
  }
})

test("displayName and productName are taken as they are", () => {
  const a = project("vscode-ext", { "package.json": JSON.stringify({ name: "vscode-ext", displayName: "Frizz for VS Code" }), "README.md": "# vscode-ext\n" })
  const b = project("desk", { "package.json": JSON.stringify({ name: "desk", productName: "Desk App" }) })
  try {
    assert.equal(detectProjectName(a.dir), "Frizz for VS Code")
    assert.equal(detectProjectName(b.dir), "Desk App")
  } finally {
    a.done()
    b.done()
  }
})

test("a name that is just the folder's, or no README at all, gives nothing", () => {
  const a = project("frizz", { "README.md": "# frizz\n" })
  const b = project("frizz", {})
  try {
    assert.equal(detectProjectName(a.dir), undefined)
    assert.equal(detectProjectName(b.dir), undefined)
  } finally {
    a.done()
    b.done()
  }
})

test("readmeTitle reads ATX and setext headings, and skips a # inside fenced code", () => {
  assert.equal(readmeTitle("Intro\n\n# **Frizz** #\n"), "Frizz")
  assert.equal(readmeTitle("[Hey API](https://heyapi.dev)\n=======\n"), "Hey API")
  assert.equal(readmeTitle("```sh\n# install it\n```\n\n# Nub\n"), "Nub")
  assert.equal(readmeTitle("## Only a subheading\n"), undefined)
  assert.equal(readmeTitle("# Tom &amp; Jerry\n"), "Tom & Jerry")
})
