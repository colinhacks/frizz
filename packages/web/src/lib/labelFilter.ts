import { proxy } from "valtio"

// THE SIDEBAR'S LABEL FILTER IS IN THE ADDRESS, `?labels=bug,ui` (maintainer 2026-11-11 and 2026-12-08: what
// the page is showing is tracked in the URL), so a reload, Back, a copied link and a second tab all show the
// board narrowed the way it was being read. lib/router.ts reads it into this proxy on every location and
// writes the proxy back, keeping the comma as typed; the sidebar reads and sets the proxy.
//
// THE FILTER RIDES ALONG ON ITS OWN BOARD. No link spells the parameter (a sidebar row, a thread link in a
// transcript, ⌘K), so a move of the page's own that lands on the same board without it keeps the filter, and
// the router writes it back onto the address. A load, Back and Forward read the address alone: an entry with
// no parameter is the board unfiltered. Another board starts unfiltered, since its labels are its own (the same
// rule as the project rail's choice, lib/projectRail.ts useProjectRailAddress).
//
// A thread is shown when it carries ANY of the labels (lib/threadLabels.ts passesLabelFilter).

/** The query parameter that names the labels the rail is filtered to. */
export const LABELS_PARAM = "labels"

/** `board`: the base path of the board the filter was set on (lib/base-path.ts basePath), null before any. */
export const labelFilter = proxy({ board: null as string | null, labels: [] as string[] })

/** The labels a query names: comma-separated, each once, in the one order the sidebar keeps them in. */
export function labelsParam(search: string): string[] {
  const value = new URLSearchParams(search).get(LABELS_PARAM) ?? ""
  return orderedLabels(value.split(",").map((name) => name.trim()).filter(Boolean))
}

/** `labels` as the query spells them: `labels=bug,needs%20review`, the comma left as a comma. Empty: "". */
export function labelsQuery(labels: readonly string[]): string {
  return labels.length ? `${LABELS_PARAM}=${labels.map(encodeURIComponent).join(",")}` : ""
}

export function orderedLabels(labels: Iterable<string>): string[] {
  return [...new Set(labels)].sort((a, b) => a.localeCompare(b))
}

/**
 * The filter a page holds once it lands on `search` on `board`: the labels the address names, else the held
 * filter after a move of the page's own on the same board, else none. `popped`: a load, Back or Forward.
 */
export function labelsOnArrival(search: string, board: string, popped: boolean, held: { board: string | null; labels: readonly string[] }): string[] {
  const named = labelsParam(search)
  if (named.length > 0 || popped || held.board !== board) return named
  return [...held.labels]
}

/** Put the filter the page holds on arrival into the proxy, leaving it alone (no notification) when it is the same. */
export function adoptLabelsParam(search: string, board: string, popped: boolean): void {
  const next = labelsOnArrival(search, board, popped, labelFilter)
  if (labelFilter.board !== board) labelFilter.board = board
  const current = labelFilter.labels
  if (next.length === current.length && next.every((name, i) => name === current[i])) return
  labelFilter.labels = next
}
