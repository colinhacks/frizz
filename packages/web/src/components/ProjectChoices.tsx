// A PROJECT'S NAME AND ITS ICON ARE CHOSEN THE SAME WAY, on every door (ProjectActions.tsx): a list of what
// Frizz found for it, each with where it came from, the one the project wears ticked, the one Frizz picks
// by itself tagged Default, and a last row for one of your own.
//
//   · Icon: every image the scan found (server project-icon.ts projectIconChoices), not only its pick, and
//     "Choose a file…". Until 2026-12-03 the menu offered "Use the detected icon", which named neither the
//     file nor where it was, and the scan's runners-up were thrown away, so a wrong pick left only an upload.
//   · Name: the folder's name and the GitHub repository's, filled into the field on a tap. A rename moved
//     the name off the folder's with no way back short of retyping it, case and all.
//
// The two differ in one place on purpose: an icon is worn the moment its row is tapped, and a name is only
// put in the field. A rename moves the project's address (RenameAddress says where to), so it keeps its
// button; a picture is swapped back in one tap on the same list.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, Folder, Github, ImagePlus, Loader2 } from "lucide-react"
import { useEffect, type ReactNode } from "react"
import type { ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { formatBytes } from "../lib/machineReadings.ts"
import { showToast } from "../store.ts"
import { ProjectSquare } from "./ProjectRail.tsx"
import { useDevicePixelRatio } from "../lib/devicePixelRatio.ts"

type IconChoices = Awaited<ReturnType<typeof rpc.projectIconChoices>>

/**
 * The list's query, keyed on what the project wears so a choice made anywhere (another tab, an upload) reads
 * the list afresh. Fresh for half a minute, so the read made as the settings open (useWarmIconChoices) is the
 * one the icon's page draws, rather than a second scan as the page mounts.
 */
function iconChoicesQuery(project: Pick<ProjectCard, "id" | "iconVersion" | "iconIsCustom">) {
  return {
    queryKey: ["projectIconChoices", project.id, project.iconVersion ?? "", project.iconIsCustom ?? false],
    queryFn: () => rpc.projectIconChoices({ id: project.id }),
    staleTime: 30_000,
  }
}

/**
 * Read the list as the settings open, not as the icon's page mounts: the page then opens on its rows rather
 * than on "Looking in the project…", which a moment later grew into the list and moved the dialog under the
 * pointer. Into the key the page reads, so the page joins the read in flight.
 */
export function useWarmIconChoices(project: ProjectCard) {
  const queryClient = useQueryClient()
  const tilePx = useTilePx()
  useEffect(() => {
    if (project.builtin) return
    void queryClient.fetchQuery(iconChoicesQuery(project)).then(
      // And each tile's picture, so the page's squares are drawn with it rather than filled a beat later.
      (data) => { for (const choice of data.choices) new Image().src = choiceSrc(project.id, choice, tilePx) },
      () => {},
    )
  }, [queryClient, project.id, project.builtin, tilePx])
}

/** The scan's images for this project, and which it wears. Home is never scanned, so it has none. */
export function useIconChoices(project: ProjectCard) {
  const queryClient = useQueryClient()
  // THE LIST STAYS UP THROUGH A CHOICE. Wearing an icon moves the key (a new `iconVersion`), and a new key
  // with nothing kept drew "Looking in the project…" for a frame, with "Your image" above it, before the same
  // rows came back: the dialog shrank and grew around the row just clicked. The last list stands in until the
  // new key's read lands.
  const choices = useQuery({ ...iconChoicesQuery(project), placeholderData: keepPreviousData })
  const report = (cause: unknown) => showToast(cause instanceof Error ? cause.message : String(cause), { duration: 7000 })
  const settle = (updated: ProjectCard, current: string | null) => {
    // The new key starts with the rows already drawn and the tick on what is now worn (projectIconUse: the
    // path picked; projectIconClear: the scan's pick, the first row), so the tick moves with the square
    // rather than a round trip later. Stale from the start (`updatedAt: 0`), so the new key still reads it
    // from the server, which has the last word.
    const shown = choices.data
    if (shown) queryClient.setQueryData<IconChoices>(iconChoicesQuery(updated).queryKey, { ...shown, current }, { updatedAt: 0 })
    queryClient.setQueryData<ProjectCard[]>(["projectsList"], (list) => list?.map((p) => (p.id === updated.id ? updated : p)))
    void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
  }
  const use = useMutation({
    mutationFn: (path: string) => rpc.projectIconUse({ id: project.id, path }),
    onSuccess: (updated, path) => settle(updated, path),
    onError: report,
  })
  // Back to what Frizz draws by itself: the scan's pick, or with nothing found, the monogram (Home: its glyph).
  const clear = useMutation({
    mutationFn: () => rpc.projectIconClear({ id: project.id }),
    onSuccess: (updated) => settle(updated, choices.data?.choices[0]?.path ?? null),
    onError: report,
  })
  return { choices, use, clear }
}

/** A tile in the list: the picture, or the glyph of a row that is not one, on the same square. */
/** The tile's largest size, `phone:size-9`. */
const TILE_PX = 36

/**
 * A tile's picture at the tile's size in device pixels (36px, the phone's; the desktop's 32 shrinks it a
 * little), as the square asks for its icon (ProjectSquare): a scan's pick is routinely a 512px logo.
 */
function useTilePx() {
  return Math.round(TILE_PX * useDevicePixelRatio())
}

function choiceSrc(projectId: string, choice: IconChoices["choices"][number], tilePx: number) {
  return `/_frizz/project-icon?id=${encodeURIComponent(projectId)}&choice=${encodeURIComponent(choice.path)}&v=${choice.version}&s=${tilePx}`
}

function Tile({ children, dashed }: { children: ReactNode; dashed?: boolean }) {
  return (
    <span
      className={`flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[30%] text-muted phone:size-9 ${
        dashed ? "border border-dashed border-border-strong" : "bg-elevated"
      }`}
    >
      {children}
    </span>
  )
}

/** One row: what it is, where it came from, and a tick when it is the project's. The row IS the act. */
export function ChoiceRow({ visual, title, size, detail, isDefault, selected, busy, onSelect, dataAttr }: {
  visual: ReactNode
  title: ReactNode
  /** A file's weight, beside its name as Finder puts it: what the tile costs to load. */
  size?: string
  detail?: ReactNode
  /** What Frizz picks when nobody chooses, so choosing it hands the choice back to Frizz. */
  isDefault?: boolean
  selected?: boolean
  busy?: boolean
  onSelect: () => void
  dataAttr?: string
}) {
  return (
    <button
      type="button"
      {...(dataAttr ? { [dataAttr]: "" } : {})}
      aria-pressed={selected ?? undefined}
      // Busy, not disabled: a disabled row fades, and a row in flight says so with its spinner.
      aria-busy={busy || undefined}
      onClick={() => { if (!busy) onSelect() }}
      className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-hover focus-visible:bg-hover active:bg-hover phone:min-h-[52px] phone:gap-3 phone:rounded-none phone:px-[18px]"
    >
      {visual}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate text-[12.5px] text-fg phone:text-[15px] phone:leading-[20px]">{title}</span>
          {isDefault ? <span className="shrink-0 text-[11px] text-muted phone:text-[12.5px]">Default</span> : null}
          {/* At the line's far end, so the list's sizes read as one column to compare down, and never
              beside Default, where two muted words ran together. */}
          {size ? <span className="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-muted phone:text-[12.5px]" data-project-icon-size="">{size}</span> : null}
        </span>
        {detail ? <span className="truncate text-[11px] text-muted phone:text-[12.5px] phone:leading-[17px]">{detail}</span> : null}
      </span>
      <span className="flex size-4 shrink-0 items-center justify-center text-accent phone:size-5">
        {busy ? <Loader2 size={14} className="animate-spin text-muted" aria-hidden /> : selected ? <Check size={15} strokeWidth={2.25} aria-label="In use" /> : null}
      </span>
    </button>
  )
}

/** "512×512, the project logo, in site/public" as a sentence's start. */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const fileName = (path: string) => path.split("/").pop() ?? path

/**
 * The icon list. `chooseFile` opens a picker and must be called inside the tap: Safari refuses a file
 * picker opened later (ProjectActions.tsx).
 */
export function IconChoiceList({ project, icon, chooseFile, uploading }: {
  project: ProjectCard
  icon: ReturnType<typeof useIconChoices>
  chooseFile: () => void
  uploading: boolean
}) {
  const data = icon.choices.data
  // WHAT THE PROJECT WEARS. A list kept from the last key (useIconChoices) names what it wore then: after an
  // upload, the old pick, ticked, with "Your image" hidden and a tap on the old pick ignored as a choice of
  // what is already worn (Pullfrog on colinhacks/frizz#269). Until the new key's read lands, the card says:
  // a custom icon is the row whose bytes it wears (`iconVersion` and a choice's `version` are both the
  // file's content hash), or with none, an upload; no custom icon is the scan's pick, the first row.
  const current = !icon.choices.isPlaceholderData
    ? (data?.current ?? null)
    : project.iconIsCustom
      ? (data?.choices.find((choice) => choice.version === project.iconVersion)?.path ?? null)
      : (data?.choices[0]?.path ?? null)
  const pending = icon.use.isPending ? icon.use.variables : icon.clear.isPending ? "" : undefined
  // The project wears an upload, which is none of the scan's: it keeps a row of its own at the top while it does.
  const uploaded = project.iconIsCustom === true && current == null
  const tilePx = useTilePx()
  return (
    <div className="flex flex-col" data-project-icon-choices="">
      {uploaded ? (
        <ChoiceRow visual={<ProjectSquare project={project} size={32} />} title="Your image" detail="Uploaded" selected dataAttr="data-project-icon-uploaded" onSelect={() => {}} />
      ) : null}
      {icon.choices.isPending ? (
        <ChoiceRow visual={<Tile><Loader2 size={15} className="animate-spin" aria-hidden /></Tile>} title="Looking in the project…" onSelect={() => {}} />
      ) : data && data.choices.length > 0 ? (
        data.choices.map((choice, index) => (
          <ChoiceRow
            key={choice.path}
            dataAttr="data-project-icon-choice"
            visual={
              <Tile>
                <img
                  src={choiceSrc(project.id, choice, tilePx)}
                  alt=""
                  className="size-full object-contain"
                />
              </Tile>
            }
            title={<span title={choice.path}>{fileName(choice.path)}</span>}
            size={formatBytes(choice.bytes)}
            detail={sentence(choice.reason)}
            isDefault={index === 0}
            selected={choice.path === current}
            busy={pending === choice.path}
            onSelect={() => { if (choice.path !== current) icon.use.mutate(choice.path) }}
          />
        ))
      ) : (
        // Nothing found: what the project draws by itself is its monogram, or Home's glyph.
        <ChoiceRow
          dataAttr="data-project-icon-default"
          visual={<ProjectSquare project={{ ...project, iconStatus: "none", iconIsCustom: undefined }} size={32} />}
          title={project.builtin ? "Home" : "Initials"}
          detail={project.builtin ? "Frizz's own icon" : "No image found in the project"}
          isDefault
          selected={!project.iconIsCustom}
          busy={pending === ""}
          onSelect={() => { if (project.iconIsCustom) icon.clear.mutate() }}
        />
      )}
      <ChoiceRow
        dataAttr="data-project-icon-file"
        visual={<Tile dashed>{uploading ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <ImagePlus size={15} aria-hidden />}</Tile>}
        title={uploading ? "Uploading…" : "Choose a file…"}
        detail="PNG, SVG, JPEG, WebP, GIF or ICO"
        busy={uploading}
        onSelect={chooseFile}
      />
    </div>
  )
}

/** The last path segment, on either separator: the registry stores native paths and Windows uses `\\`. */
export function folderName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).pop() ?? path
}

/**
 * The names Frizz can offer: the folder's, which is what a project is called until it is renamed (so it is
 * the Default), and the GitHub repository's when it differs. Home is named by Frizz, and offers none.
 */
export function nameSuggestions(project: ProjectCard): { value: string; source: string; icon: typeof Folder; isDefault: boolean }[] {
  if (project.builtin) return []
  const folder = folderName(project.path)
  const repo = project.githubRepo?.split("/")[1]
  if (!repo || repo === folder) {
    return [{ value: folder, source: repo ? "Folder and GitHub repository" : "Folder name", icon: Folder, isDefault: true }]
  }
  return [
    { value: folder, source: "Folder name", icon: Folder, isDefault: true },
    { value: repo, source: `GitHub repository, ${project.githubRepo}`, icon: Github, isDefault: false },
  ]
}

/** The name list, under the rename field: a tap puts the name in the field, and the field's button renames. */
export function NameChoiceList({ project, name, onPick }: { project: ProjectCard; name: string; onPick: (value: string) => void }) {
  const suggestions = nameSuggestions(project)
  if (suggestions.length === 0) return null
  return (
    <div className="flex flex-col" data-project-name-choices="">
      {suggestions.map((suggestion) => (
        <ChoiceRow
          key={suggestion.value + suggestion.source}
          dataAttr="data-project-name-choice"
          visual={<Tile><suggestion.icon size={15} aria-hidden /></Tile>}
          title={suggestion.value}
          detail={suggestion.source}
          isDefault={suggestion.isDefault}
          selected={name.trim() === suggestion.value}
          onSelect={() => onPick(suggestion.value)}
        />
      ))}
    </div>
  )
}
