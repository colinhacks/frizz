import { useRef, useState, type ReactElement } from "react"
import { Pencil, type LucideIcon } from "lucide-react"
import { lazyModule } from "../lib/lazyModule.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { COMMENTABLE_ATTR, isEditableDiagram, proseBefore } from "../lib/transcriptComments.ts"
import { showToast } from "../store.ts"
import { MermaidDiagram } from "./CodexRichOutput.tsx"
import { BLOCK_RADIUS } from "./TranscriptCard.tsx"
import { useDiagramSuggestion } from "./TranscriptComments.tsx"

type Editor = typeof import("./DiagramEditor.tsx").default
const loadEditor = lazyModule(() => import("./DiagramEditor.tsx"))
// Asked for as the pointer arrives, so it is usually in by the click.
const warmEditor = () => void loadEditor().catch(() => {})

/** A finger's target around a small text button; the button is positioned. */
const FINGER = "pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-3 pointer-coarse:after:content-['']"
const ACTION = `relative ${FINGER} rounded-md px-1.5 py-0.5 outline-none transition-colors hover:bg-panel-2 hover:text-fg/85 focus-visible:ring-1 focus-visible:ring-focus-ink-60`

/** A button's icon and words on one line, the icon's middle on the middle of the capitals (`cap` is the font's
 *  own). Centering their boxes instead left the icons here 0.6 to 1.3px low, measured 2026-12-29.
 *  The margin takes back the icon's own empty edge, so both ends of a button have the same room. */
export function IconLabel({ icon: Icon, children }: { icon: LucideIcon; children: string }): ReactElement {
  return (
    <span className="inline-flex items-baseline gap-1.5 leading-4">
      <Icon aria-hidden className="-ml-0.5 size-[1em] shrink-0 translate-y-[calc(0.5em_-_0.5cap)]" />
      {children}
    </span>
  )
}

/**
 * A diagram in an agent's message. The message is a record, so an edit never rewrites it: it waits as one of
 * the thread's pending comments, drawn over the agent's version until the next send carries it.
 */
export function TranscriptDiagram({ source, copy }: { source: string; copy: number }): ReactElement {
  const suggestion = useDiagramSuggestion(source, copy)
  const ref = useRef<HTMLDivElement>(null)
  const [Editor, setEditor] = useState<Editor | null>(null)
  const [opening, setOpening] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  if (!suggestion || !isEditableDiagram(source)) return <MermaidDiagram source={source} />
  const { pending } = suggestion
  const drawn = pending?.diagram && !showOriginal ? pending.diagram.edited : source
  const edit = async () => {
    setOpening(true)
    try {
      const { default: loaded } = await loadEditor()
      setEditor(() => loaded)
    } catch {
      showToast("Couldn’t load the diagram editor. Try again.")
    }
    setOpening(false)
  }
  const opens = { disabled: opening, "aria-busy": opening, onPointerEnter: warmEditor, onFocus: warmEditor, onClick: () => void edit() }
  return (
    <div ref={ref} data-diagram={source} data-diagram-comment={pending?.id} className="group/diagram">
      <div className={`relative ${BLOCK_RADIUS} ${pending && !showOriginal ? "ring-1 ring-attention/60" : ""}`}>
        <MermaidDiagram source={drawn} />
        {/* Half over the box's top edge: the drawing fills the box to within its 16px of padding, and a button
            inside a corner covered whatever shape stood there. Under a finger it is always drawn, as the copy
            button on a code block is. Its own layer, because the box lands on a fraction of a pixel in the prose
            and the browser rounds the words' place but not the icon's. */}
        {!pending && (
          <button
            type="button"
            data-diagram-edit=""
            {...opens}
            className={`button-outline ${FINGER} absolute right-3 -top-3 flex h-6 items-center will-change-transform rounded-md bg-panel px-2 text-[12px] text-muted opacity-0 outline-none transition-opacity hover:text-fg focus-visible:opacity-100 group-hover/diagram:opacity-100 pointer-coarse:opacity-100`}
          >
            <IconLabel icon={Pencil}>Suggest an edit</IconLabel>
          </button>
        )}
      </div>
      {pending && (
        <div data-diagram-pending="" className="mt-1.5 flex flex-wrap items-baseline gap-x-1 text-[11.5px] text-muted-70">
          <span className="mr-auto text-attention">{showOriginal ? "The agent’s version" : "Your suggested edit, sent with your next message"}</span>
          {/* Pulled out by the buttons' own padding, so their words stand on the diagram's edges. */}
          <span className="-mx-1.5 flex gap-x-1">
            <button type="button" onClick={() => setShowOriginal((was) => !was)} className={ACTION}>{showOriginal ? "Show edit" : "Show original"}</button>
            <button type="button" data-diagram-edit="" {...opens} className={ACTION}>Edit</button>
            <button type="button" data-diagram-discard="" onClick={() => { suggestion.discard(); setShowOriginal(false) }} className={ACTION}>Discard</button>
          </span>
          {pending.text && <p className="w-full whitespace-pre-wrap text-[12px] text-muted">{pending.text}</p>}
        </div>
      )}
      <SheetPresence>
        {Editor ? (
          <Editor
            source={source}
            edited={pending?.diagram?.edited ?? source}
            note={pending?.text ?? ""}
            onClose={() => setEditor(null)}
            onSave={(edited, note) => {
              const message = ref.current?.closest(`[${COMMENTABLE_ATTR}]`)
              suggestion.save({ edited, note, at: message && ref.current ? proseBefore(message, ref.current) : undefined })
              setShowOriginal(false)
              setEditor(null)
            }}
          />
        ) : null}
      </SheetPresence>
    </div>
  )
}
