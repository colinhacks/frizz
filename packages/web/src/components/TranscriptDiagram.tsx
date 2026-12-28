import { lazy, Suspense, useRef, useState, type ReactElement } from "react"
import { Pencil } from "lucide-react"
import { COMMENTABLE_ATTR, diagramKeyword, proseBefore } from "../lib/transcriptComments.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { useTouchPrimary } from "../lib/touch.ts"
import { MermaidDiagram } from "./CodexRichOutput.tsx"
import { BLOCK_RADIUS } from "./TranscriptCard.tsx"
import { useDiagramSuggestion } from "./TranscriptComments.tsx"

const DiagramEditor = lazy(() => import("./DiagramEditor.tsx"))

/** The diagrams a change can be suggested on. Visimer edits more; these are the two an agent draws most. */
const EDITABLE = new Set(["flowchart", "graph", "sequenceDiagram"])

const ACTION = "rounded-md px-1.5 py-0.5 outline-none transition-colors hover:bg-panel-2 hover:text-fg/85 focus-visible:ring-1 focus-visible:ring-focus-ink-60"

/**
 * A diagram in an agent's message. The message is a record, so an edit never rewrites it: it waits as one of
 * the thread's pending comments, drawn over the agent's version until the next send carries it.
 */
export function TranscriptDiagram({ source }: { source: string }): ReactElement {
  const suggestion = useDiagramSuggestion(source)
  const touch = useTouchPrimary()
  const ref = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  if (!suggestion || !EDITABLE.has(diagramKeyword(source))) return <MermaidDiagram source={source} />
  const { pending } = suggestion
  const drawn = pending?.diagram && !showOriginal ? pending.diagram.edited : source
  return (
    <div ref={ref} data-diagram={source} data-diagram-comment={pending?.id} className="group/diagram">
      <div className={`relative ${BLOCK_RADIUS} ${pending && !showOriginal ? "ring-1 ring-attention/60" : ""}`}>
        <MermaidDiagram source={drawn} />
        {!touch && !pending && (
          <button
            type="button"
            data-diagram-edit=""
            onClick={() => setEditing(true)}
            className="button-outline absolute right-2 top-2 flex items-center gap-1.5 rounded-md bg-panel px-2 py-1 text-[11.5px] text-muted opacity-0 outline-none transition-opacity hover:text-fg focus-visible:opacity-100 group-hover/diagram:opacity-100"
          >
            <Pencil aria-hidden size={11} strokeWidth={2} />
            Suggest an edit
          </button>
        )}
      </div>
      {pending && (
        <div data-diagram-pending="" className="mt-1.5 flex flex-wrap items-baseline gap-x-1 text-[11.5px] text-muted-70">
          <span className="mr-auto text-attention">{showOriginal ? "The agent’s version" : "Your suggested edit, sent with your next message"}</span>
          <button type="button" onClick={() => setShowOriginal((was) => !was)} className={ACTION}>{showOriginal ? "Show edit" : "Show original"}</button>
          {!touch && <button type="button" onClick={() => setEditing(true)} className={ACTION}>Edit</button>}
          <button type="button" data-diagram-discard="" onClick={() => { suggestion.discard(); setShowOriginal(false) }} className={ACTION}>Discard</button>
          {pending.text && <p className="w-full whitespace-pre-wrap text-[12px] text-muted">{pending.text}</p>}
        </div>
      )}
      <Suspense fallback={null}>
        <SheetPresence>
          {editing ? (
            <DiagramEditor
              source={source}
              edited={pending?.diagram?.edited ?? source}
              note={pending?.text ?? ""}
              onClose={() => setEditing(false)}
              onSave={(edited, note) => {
                const message = ref.current?.closest(`[${COMMENTABLE_ATTR}]`)
                suggestion.save({ edited, note, at: message && ref.current ? proseBefore(message, ref.current) : undefined })
                setShowOriginal(false)
                setEditing(false)
              }}
            />
          ) : null}
        </SheetPresence>
      </Suspense>
    </div>
  )
}
