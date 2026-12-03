import { useEffect, useState } from "react"
import type { ChangelogEntry } from "@frizz/shared"

// Which page of the changelog (components/ChangelogDrawer.tsx) is showing: the list of one package's
// releases, or one release. The host draws the bar, so its back control steps back through these: the
// sheet's ← from ⌘K or the update toast, and the phone Settings sheet's "‹ Settings" (SettingsDrawer.tsx).
// Kept out of the component's chunk so Settings can hold it before that chunk has loaded.

export type Product = ChangelogEntry["package"]

export type ChangelogNav = {
  /** The release whose page is open (`server@0.15.69`), or null on the list. */
  release: string | null
  product: Product
  setProduct: (product: Product) => void
  open: (key: string) => void
  back: () => void
}

/** Which page of the changelog is showing. The host draws the bar, so its ← steps back through these. */
export function useChangelogNav(at?: string): ChangelogNav {
  const [release, setRelease] = useState<string | null>(at ?? null)
  const [product, setProduct] = useState<Product>(productOf(at) ?? "server")
  // A second open from the update toast re-aims the open layer.
  useEffect(() => {
    if (!at) return
    setRelease(at)
    setProduct(productOf(at) ?? "server")
  }, [at])
  return {
    release,
    product,
    setProduct,
    open: (key) => {
      setRelease(key)
      setProduct(productOf(key) ?? "server")
    },
    back: () => setRelease(null),
  }
}

const productOf = (key: string | undefined): Product | undefined => {
  const pkg = key?.split("@")[0]
  return pkg === "server" || pkg === "shell" ? pkg : undefined
}

export const PACKAGE_LABEL: Record<Product, string> = {
  server: "Frizz",
  shell: "npx frizz",
}

/** A release page's bar title: `Frizz 0.15.69`. */
export function releaseTitle(key: string): string {
  const [pkg, version] = key.split("@")
  return `${PACKAGE_LABEL[productOf(key) ?? "server"] ?? pkg} ${version ?? ""}`.trim()
}
