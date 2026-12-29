import { useMemo, useRef } from "react"
import type { ProfileGridGroup } from "../lib/profileGrid.ts"

/** A model menu's groups, with the Codex rows as they stood when it opened. Opening the menu asks for the
 *  Codex models again (useDispatchProfile recheckMenu), and a new version takes its predecessor's row, so an
 *  answer landing under the pointer made a click save a model nobody had read. The next opening draws it. */
export function useSteadyCodexRows(groups: readonly ProfileGridGroup[], open: boolean): readonly ProfileGridGroup[] {
  const codex = groups.find((group) => group.id === "codex")
  const heldRef = useRef(codex)
  if (!open || !heldRef.current) heldRef.current = codex
  const held = heldRef.current
  return useMemo(() => {
    if (!codex || !held || held === codex) return groups
    const rows = { options: held.options, moreOptions: held.moreOptions, moreLabel: held.moreLabel }
    return groups.map((group) => group === codex ? { ...group, ...rows } : group)
  }, [groups, codex, held])
}
