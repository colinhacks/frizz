import { paneEnabled } from "../store.ts"
import { isConsolePath } from "./base-path.ts"
import { boardThreadHref, spaNavigate } from "./router.ts"
import { standaloneThreadHref } from "./standaloneThreadRoute.ts"
import { focusComposerNext, paneProto } from "./threadPane.ts"
import { splitThreadKey, threadKey, type ThreadKeyParts } from "./threadKey.ts"

// A THREAD OF ANOTHER PROJECT, opened from a project's page: ⌘K finds them (lib/searchScopes.ts) and names
// each by its key. It is opened on its own project's page, since this one holds this project's board alone.

/** The other project's thread `id` names on this page; null for one of the page's own. All projects holds
 *  every project's board, so every key there is its own. */
export function elsewhereThread(id: string): ThreadKeyParts | null {
  return isConsolePath() ? null : splitThreadKey(id)
}

/** Its address: its project's board with the thread open on it. */
export function elsewhereThreadHref({ project, slug }: ThreadKeyParts): string {
  return boardThreadHref(slug, project)
}

/** Open it the way openThreadFocused opens one of this page's: full screen when the pane is, and with the caret
 *  in its prompt box on a desktop board. */
export function openThreadElsewhere(thread: ThreadKeyParts): void {
  const pane = paneEnabled()
  if (pane) focusComposerNext()
  spaNavigate(pane && paneProto.folded ? standaloneThreadHref(threadKey(thread.project, thread.slug)) : elsewhereThreadHref(thread))
}
