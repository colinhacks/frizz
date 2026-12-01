import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRef, useState, type KeyboardEvent } from "react"
import { Check } from "lucide-react"
import { PROJECT_COLORS, isProjectColor, type ProjectCard, type ProjectColor } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { ProjectSquare } from "./ProjectRail.tsx"
import { Dialog } from "./ui/Dialog.tsx"

// CHOOSE A PROJECT'S COLOR — "Choose a color…" in the project's actions (ProjectActions.tsx), so every
// door that offers the project's other actions offers this one: the crumb's dropdown, the rail's
// right-click, the grid tile's ⋯ menu and the phone's project sheet.
//
// A DIALOG, like Rename beside it, because every one of those doors is a menu or a sheet that closes on
// the click: the dialog is what outlives it (ProjectActions `host`). One click picks and closes; there is
// nothing to confirm, and picking again is how a choice is undone.
//
// THE SQUARE ABOVE THE SWATCHES PREVIEWS the one under the pointer or the focus, so the ring is judged
// where it will be drawn, on the project's own picture, before anything is saved.

/** In sentence case for the swatch's accessible name: the stored names are lowercase keys. */
const label = (color: ProjectColor) => color[0]!.toUpperCase() + color.slice(1)

export function ProjectColorDialog({ project, onClose }: { project: ProjectCard; onClose: () => void }) {
  const current = isProjectColor(project.color) ? project.color : null
  const [previewed, setPreviewed] = useState<ProjectColor | null | undefined>(undefined)
  const shown = previewed === undefined ? current : previewed
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: (color: ProjectColor | null) => rpc.projectSetColor({ id: project.id, color }),
    onSuccess: (updated) => {
      // Into the cached list at once, as a rename is: the projects-changed broadcast refetches it too, but
      // the square should not wait a round trip to wear what was just picked.
      queryClient.setQueryData<ProjectCard[]>(["projectsList"], (list) => list?.map((p) => (p.id === updated.id ? updated : p)))
      void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      onClose()
    },
  })
  const error = save.error instanceof Error ? save.error.message : save.error ? String(save.error) : null
  const choices: (ProjectColor | null)[] = [null, ...PROJECT_COLORS]
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  // ONE TAB STOP, arrows between the swatches (a toolbar's roving focus): nine Tab presses to get past a
  // row of colors is a row nobody tabs through. Arrows only MOVE; Enter or Space picks, so walking the row
  // previews each color without saving any of them.
  const [focusIndex, setFocusIndex] = useState(Math.max(0, choices.indexOf(current)))
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0
    const to = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 : step ? (focusIndex + step + choices.length) % choices.length : -1
    if (to < 0) return
    event.preventDefault()
    setFocusIndex(to)
    buttons.current[to]?.focus()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !save.isPending) onClose() }}
      title={`Color for ${project.name}`}
      className="w-[360px] max-w-[92vw] phone:top-[calc(env(safe-area-inset-top)+12px)] phone:translate-y-0"
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        buttons.current[focusIndex]?.focus()
      }}
    >
      <div className="flex flex-col gap-3.5 p-4 text-[12.5px] leading-relaxed text-muted phone:text-[14px]">
        <div className="flex items-center gap-3">
          {/* Its own box, so the sentence beside it cannot squeeze the square out of shape. */}
          <span className="shrink-0">
            <ProjectSquare project={{ ...project, color: shown ?? undefined }} size={34} />
          </span>
          <p className="min-w-0">Marks this project's square everywhere, so its threads stand out in All projects.</p>
        </div>
        <div
          role="toolbar"
          aria-label="Project color"
          onKeyDown={onKeyDown}
          onPointerLeave={() => setPreviewed(undefined)}
          // A phone fits five 44px targets across the dialog, so the nine sit in two even rows of a grid
          // rather than wrapping six and three.
          className="flex flex-wrap gap-2 phone:grid phone:grid-cols-5 phone:justify-items-center phone:gap-1"
        >
          {choices.map((color, index) => {
            const selected = color === current
            const name = color ? label(color) : "No color"
            return (
              <button
                key={color ?? "none"}
                ref={(el) => { buttons.current[index] = el }}
                type="button"
                tabIndex={index === focusIndex ? 0 : -1}
                aria-label={name}
                aria-pressed={selected}
                title={name}
                data-project-color-choice={color ?? "none"}
                disabled={save.isPending}
                onPointerEnter={() => setPreviewed(color)}
                onFocus={() => { setFocusIndex(index); setPreviewed(color) }}
                onBlur={() => setPreviewed(undefined)}
                onClick={() => (selected ? onClose() : save.mutate(color))}
                // 24px swatches in a 28px box, with a 2px ring outside them when chosen; on a phone the box
                // grows to the 44px finger target and the swatch to 32px.
                className="group relative flex h-7 w-7 shrink-0 items-center justify-center rounded-[30%] outline-none disabled:opacity-60 phone:h-11 phone:w-11"
              >
                <span
                  aria-hidden
                  className={`flex h-6 w-6 items-center justify-center rounded-[30%] phone:h-8 phone:w-8 ${color ? "" : "border border-border-strong"} ${
                    selected ? "ring-2 ring-fg/70 ring-offset-2 ring-offset-panel" : "group-hover:ring-1 group-hover:ring-fg/30 group-hover:ring-offset-2 group-hover:ring-offset-panel"
                  } group-focus-visible:ring-2 group-focus-visible:ring-focus-accent-60 group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-panel`}
                  style={color ? { background: `var(--project-${color})` } : undefined}
                >
                  {color === null ? (
                    // No color: an empty swatch struck through, the conventional "none" of a color row.
                    <svg viewBox="0 0 24 24" className="h-full w-full text-muted-60">
                      <path d="M5.5 18.5 18.5 5.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  ) : selected ? (
                    <Check size={14} strokeWidth={2.5} className="text-bg" />
                  ) : null}
                </span>
              </button>
            )
          })}
        </div>
        {error ? <p className="text-[11.5px] text-danger phone:text-[13.5px]">{error}</p> : null}
      </div>
    </Dialog>
  )
}
