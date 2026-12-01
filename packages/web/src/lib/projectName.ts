import type { BoardSnapshot, ProjectCard } from "@frizz/shared"

// WHAT A PROJECT IS CALLED, wherever a page names it: the registry's name, the one the operator can change.
//
// The card (`projectsList`) and the board carry the same one (router `projectCard` and board.ts both read
// `registryDisplayName`), so the board's stands in until the list answers. The surfaces that head a project
// read it here: the phone board's header (MobileBoard), the desktop crumb and the rail's crumb (StatusRow,
// ProjectCrumb), and the phone's new-thread page (NewThreadModal). Those that already hold a card read its
// `name`: the Projects tab's rows, the project sheet's header, the Console's project chip, the rail and the
// grid.
//
// The origin's owner/repo is NOT a name for the project. It names the REPOSITORY, which is why it is a
// row of its own wherever it appears: the GitHub link (`githubRepo`) in the crumb's menu, the rail crumb
// and the phone's project sheet. Headings drifted onto it twice: the phone header read it until
// colinhacks/frizz#125, so a folder `my-app` whose origin is `acme/widgets` was two projects, and a rename
// never reached it; the phone's new-thread page read its repo half until the list answered.
//
// The one deliberate exception is the browser tab's title (App.tsx, ThreadPane.tsx, StandaloneThreadPage.tsx),
// which leads with the repo label because a tab truncates from the end and the repo is what tells two open
// boards apart. `projectName.guard.test.ts` keeps the label out of every other file.

/** The project's name: the card's when the list has answered, the board's until then, null with neither. */
export function projectDisplayName(
  card: Pick<ProjectCard, "name"> | null | undefined,
  board: Partial<Pick<BoardSnapshot, "projectName" | "projectLabel">> | null | undefined,
): string | null {
  if (card) return card.name
  const name = board?.projectName?.trim()
  if (name) return name
  // A board from before `projectName`, which the desktop crumb has always named by its label's last
  // segment: the repo's half of owner/repo, or the label whole when it is a directory's name.
  const label = board?.projectLabel?.trim() ?? ""
  return label.slice(label.lastIndexOf("/") + 1).trim() || null
}
