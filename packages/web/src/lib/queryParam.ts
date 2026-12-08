/**
 * `search` with `name` set to `value` (or removed, for null), every other part kept exactly as it is spelled.
 * Not through URLSearchParams' serializer, which rewrites what it did not change: a Console key's `~` comes
 * back as `%7E` (lib/router.ts withThreadParam). For the view parameters the page carries beside its thread
 * (lib/projectRail.ts `projects=`, lib/consoleBoard.ts `group=`), whose values need no escaping.
 */
export function withQueryParam(search: string, name: string, value: string | null): string {
  const kept = search.replace(/^\?/, "").split("&").filter((part) => part !== "" && part.split("=")[0] !== name)
  if (value !== null) kept.push(`${name}=${value}`)
  return kept.length > 0 ? `?${kept.join("&")}` : ""
}
