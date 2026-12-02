import { useQuery } from "@tanstack/react-query"
import { ChevronDown, Copy, ExternalLink, FolderOpen } from "lucide-react"
import type { LocalFileApps } from "../api/contract.ts"
import { fileRpc } from "../lib/consoleProjects.ts"
import { settleLocalOpen } from "../lib/local-file-links.ts"
import { fileKind, openAction, rememberOpenChoice, useOpenChoice, type OpenAction, type OpenChoice } from "../lib/openWith.ts"
import { settingsQuery } from "../hooks/useSettingsAutosave.tsx"
import { showToast } from "../store.ts"
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/Menu.tsx"

// THE READER'S OPEN BUTTON, a split button: the left half opens the file where this kind of file went
// last (lib/openWith.ts), the caret lists every app the OS says can open it, the file manager and the
// path. A pick from the list is remembered for the file's extension and done at once. Exported through
// MarkdownDrawer's OpenAction, which the drawer and the /full split viewer both draw.
//
// NO BORDER AND NO RESTING FILL, like the sheet's X at the other corner (maintainer 2026-10-29, of this
// reader: "No borders ever, just a background color change"). A hover fills the pair with `bg-hover` so it
// reads as one control, and the half under the pointer with `bg-hover-strong`. The caret sits 13px of ink
// from the label: at the 18px it first had, it read as a control of its own at rest. `-mr-[6.5px]` hands
// its padding and the chevron's own 2.5px inset back to the footer, so its ink ends on the footer's text
// edge as the word "Open" did (measured 2026-12-01).

// The answer for the last file of each kind, drawn while this file's own is asked for: the apps for one
// Markdown file are the apps for the next, so the button does not change its words a beat after it opens.
const lastByKind = new Map<string, LocalFileApps>()
let lastReveal: LocalFileApps["reveal"] | undefined

function appsQuery(path: string) {
  return {
    queryKey: ["localFileApps", path],
    queryFn: async () => {
      // A fixture's catch-all stub answers `{}` to every read, and a reader must still draw over it.
      const raw: Partial<LocalFileApps> = await fileRpc(path).localFileApps({ path })
      const answer: LocalFileApps = { apps: raw.apps ?? [], defaultApp: raw.defaultApp ?? null, reveal: raw.reveal ?? { label: "Show in folder" } }
      lastByKind.set(fileKind(path), answer)
      lastReveal = answer.reveal
      return answer
    },
    staleTime: 60_000,
    retry: false,
    placeholderData: () => lastByKind.get(fileKind(path)) ?? (lastReveal && { apps: [], defaultApp: null, reveal: lastReveal }),
  }
}

/**
 * One open. By PATH (`fileRpc`), like every other file call: a reader drawer has no ProjectScope, and on
 * the Console a plain `rpc.openLocalFile` is refused for naming no project.
 */
export function openOutsideFrizz(path: string, input: { with?: "system" | "reveal"; app?: string } = {}): Promise<void> {
  return fileRpc(path)
    .openLocalFile({ path, ...input })
    .then(settleLocalOpen)
    .catch((error) => showToast(`Could not open local file: ${(error as Error).message.slice(0, 100)}`))
}

function run(path: string, input: { with?: "system" | "reveal"; app?: string }): void {
  void openOutsideFrizz(path, input)
}

function perform(path: string, action: OpenAction): void {
  if (action.kind === "app") run(path, { app: action.app.path })
  else if (action.kind === "reveal") run(path, { with: "reveal" })
  else if (action.kind === "default") run(path, { with: "system" })
  else run(path, {})
}

function pick(path: string, choice: OpenChoice): void {
  rememberOpenChoice(path, choice)
  if (choice.kind === "app") run(path, { app: choice.path })
  else run(path, { with: choice.kind === "reveal" ? "reveal" : "system" })
}

// An app's icon is LaunchServices' own, drawn at 32px for 16. Its artwork sits inside a transparent margin
// (a macOS icon's plate is about 80% of its canvas), so 16px of box is about 13px of ink: a lucide glyph's
// size beside 12px text.
function AppIcon({ src }: { src: string }) {
  return <img src={src} alt="" aria-hidden="true" draggable={false} className="size-4 max-w-none shrink-0" />
}

function ActionIcon({ action }: { action: OpenAction }) {
  const src = action.kind === "app" ? action.app.icon : action.kind === "default" ? undefined : action.icon
  if (src) return <AppIcon src={src} />
  if (action.kind === "reveal") return <FolderOpen size={12} aria-hidden="true" />
  if (action.kind === "preference" && action.copy) return <Copy size={12} aria-hidden="true" />
  return <ExternalLink size={12} aria-hidden="true" />
}

function actionLabel(action: OpenAction): string {
  return action.kind === "app" ? `Open in ${action.app.name}` : action.kind === "default" ? "Open" : action.label
}

export function OpenWithButton({ path }: { path: string }) {
  const offered = useQuery(appsQuery(path)).data
  const preference = useQuery(settingsQuery(undefined)).data?.localFileOpener ?? "system"
  const action = openAction(useOpenChoice(path), offered, preference)
  const label = actionLabel(action)
  const apps = offered?.apps ?? []
  const [defaultApp, others] = apps[0] && apps[0].path === offered?.defaultApp ? [apps[0], apps.slice(1)] : [undefined, apps]
  const reveal = offered?.reveal.label ?? lastReveal?.label ?? "Show in folder"
  const revealIcon = offered?.reveal.icon ?? lastReveal?.icon

  return (
    <div data-open-with className="-mr-[6.5px] flex items-center rounded-md transition-colors hover:bg-hover has-[[data-state=open]]:bg-hover">
      <button
        type="button"
        onClick={() => perform(path, action)}
        onMouseDown={(e) => e.preventDefault()}
        className="flex items-center gap-1.5 rounded-l-md py-1 pl-2.5 pr-1.5 text-[12px] font-medium text-fg/80 outline-none transition-colors hover:bg-hover-strong hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
        title={`${label}: ${path}`}
      >
        <ActionIcon action={action} />
        {label}
      </button>
      <Menu>
        <MenuTrigger
          aria-label="Open with…"
          onMouseDown={(e) => e.preventDefault()}
          className="flex items-center self-stretch rounded-r-md px-1 text-muted outline-none transition-colors hover:bg-hover-strong hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60 data-[state=open]:bg-hover-strong data-[state=open]:text-fg"
        >
          <ChevronDown size={12} aria-hidden="true" />
        </MenuTrigger>
        <MenuContent>
          {defaultApp && (
            <MenuItem icon={defaultApp.icon && <AppIcon src={defaultApp.icon} />} onSelect={() => pick(path, { kind: "app", path: defaultApp.path, name: defaultApp.name })}>
              {defaultApp.name}
            </MenuItem>
          )}
          {defaultApp && others.length > 0 && <MenuSeparator />}
          {others.map((app) => (
            <MenuItem key={app.path} icon={app.icon && <AppIcon src={app.icon} />} onSelect={() => pick(path, { kind: "app", path: app.path, name: app.name })}>
              {app.name}
            </MenuItem>
          ))}
          {/* Where the OS is not asked (Linux, Windows), its default app stands in for the list. */}
          {apps.length === 0 && (
            <MenuItem icon={<ExternalLink size={13} />} onSelect={() => pick(path, { kind: "default" })}>
              Default app
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem icon={revealIcon ? <AppIcon src={revealIcon} /> : <FolderOpen size={13} />} onSelect={() => pick(path, { kind: "reveal", label: reveal })}>
            {reveal}
          </MenuItem>
          <MenuItem icon={<Copy size={13} />} onSelect={() => void settleLocalOpen({ action: "copy", path })}>
            Copy path
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  )
}
