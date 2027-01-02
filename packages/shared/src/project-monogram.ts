// THE SQUARE A PROJECT WITH NO ICON WEARS: one or two letters of its name on a color of its own, or Home's mark.
// The rail draws it (web components/ProjectRail.tsx), and the server draws it as a picture for the browser tab of an
// agent's HTML page (server project-icon.ts projectIconDataUri), so what it says and in which color is worked out here.

/**
 * A stable hue per project, from its id.
 *
 * A monogram is what a project with no icon gets, and forty gray squares would defeat the point of a
 * rail entirely: color is doing the identifying. The id is a UUID and never changes, so a project's
 * color is stable across machines, renames and moves; hashing the NAME would reshuffle the rail
 * whenever someone renamed something.
 */
function monogramHue(id: string): number {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 360
  return hash
}

/**
 * Low saturation and lightness: the tile sits against a near-black rail and must read as a surface with a letter on
 * it, not as a color chip. The letter carries the same hue at full brightness, so the pair is legible at any hue.
 */
export function monogramColors(id: string): { tile: string; letter: string } {
  const hue = monogramHue(id)
  return { tile: `hsl(${hue} 32% 24%)`, letter: `hsl(${hue} 55% 78%)` }
}

/**
 * One or two letters, from word boundaries rather than the first two characters.
 *
 * `standard-schema` reads as SS and `fray` as F. Two letters is the ceiling: three stops being a
 * monogram and starts being unreadable text at 40px. `small` is a square with room for one.
 */
export function monogram(name: string, small = false): string {
  const words = name.split(/[\s\-_./]+/u).filter(Boolean).map((word) => [...word])
  const letters = words.length === 0 ? ["?"] : words.length === 1 ? words[0]!.slice(0, 2) : [words[0]![0]!, words[1]![0]!]
  return letters.slice(0, small ? 1 : 2).join("").toUpperCase()
}

/** Home's mark, a tilde, as a stroke in a 24-unit box: what the built-in Home project wears until it is given a picture. */
export const HOME_MARK = "M4.5 14.4C5.8 8.2 9.2 8.2 12 12C14.8 15.8 18.2 15.8 19.5 9.6"
