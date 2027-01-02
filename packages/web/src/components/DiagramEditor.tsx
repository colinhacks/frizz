import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react"
import { MermaidWysiwyg, type MermaidCanvasView, type MermaidWysiwygEditor } from "@visimer/react"
import { Plus, Redo2, Spline, Undo2 } from "lucide-react"
import { diagramDiff, diagramKeyword } from "../lib/transcriptComments.ts"
import { useVisibleHeight } from "../lib/keyboardInset.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { useTouchPrimary } from "../lib/touch.ts"
import { NO_AUTOFILL } from "../lib/autofill.ts"
import { correctCanvas } from "../lib/visimerCanvas.ts"
import { sandboxedMermaid } from "./CodexRichOutput.tsx"
import { IconLabel } from "./TranscriptDiagram.tsx"
import { Dialog, PHONE_FROM_TOP } from "./ui/Dialog.tsx"

const CHROME = {
  "--mw-chrome-bg": "var(--color-panel)",
  "--mw-chrome-border": "var(--color-border)",
  "--mw-chrome-fg": "var(--color-fg)",
  "--mw-chrome-dim": "var(--color-muted)",
  "--mw-chrome-hover": "var(--color-hover)",
  "--mw-editor-bg": "var(--color-panel-2)",
} as CSSProperties

const TOOL = "button-outline flex h-[26px] items-center rounded-md px-2 text-[12px] text-muted outline-none transition-colors hover:bg-panel-2 hover:text-fg disabled:opacity-40 pointer-coarse:h-10 pointer-coarse:px-3 pointer-coarse:text-[13px]"

/** Visimer's canvas over one diagram, and the words that go with the change. Its own chunk: nothing here is
 *  loaded until a human opens it. */
export default function DiagramEditor({ source, edited, note, onSave, onClose }: {
  source: string
  edited: string
  note: string
  onSave: (edited: string, note: string) => void
  onClose: () => void
}): ReactElement {
  const [code, setCode] = useState(edited)
  const [text, setText] = useState(note)
  const [connecting, setConnecting] = useState(false)
  const editor = useRef<MermaidWysiwygEditor | null>(null)
  const view = useRef<MermaidCanvasView | null>(null)
  const touch = useTouchPrimary()
  // A phone's editor fills what the keyboard leaves, so the label being typed and the note stay above it.
  const visibleHeight = useVisibleHeight(useIsMobile())
  // Escape or a click outside never throws away an edit: Escape drops the selection first, and a changed
  // diagram closes only by its × or by being added.
  const stray = useRef(false)
  useEffect(() => {
    const note = (event: KeyboardEvent | PointerEvent) => {
      stray.current = event instanceof KeyboardEvent ? event.key === "Escape" : !(event.target as Element | null)?.closest?.('[role="dialog"]')
    }
    window.addEventListener("keydown", note, true)
    window.addEventListener("pointerdown", note, true)
    return () => {
      window.removeEventListener("keydown", note, true)
      window.removeEventListener("pointerdown", note, true)
    }
  }, [])
  const close = () => {
    if (stray.current) {
      if (editor.current?.selection.length) return editor.current.clearSelection()
      if (code !== edited || text !== note) return
    }
    onClose()
  }
  const changed = code.trim() !== source.trim()
  const rows = useMemo(() => diagramDiff({ source, edited: code }).filter((row) => row.sign !== " "), [source, code])
  const flowchart = diagramKeyword(source) !== "sequenceDiagram"
  const hint = connecting ? "Drag from one shape to another to draw an arrow."
    : touch ? "Double-tap text to change it. Tap a shape for more."
    : "Double-click text to change it. Click a shape or an arrow for more, or select one and press Delete."
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) close() }}
      title="Suggest an edit to this diagram"
      className={`w-[980px] max-w-[92vw] max-h-[88vh] ${PHONE_FROM_TOP} phone:h-[calc(100dvh-env(safe-area-inset-top)-24px)] phone:max-h-none`}
      style={visibleHeight ? { height: `calc(${visibleHeight}px - env(safe-area-inset-top) - 24px)` } : undefined}
      footer={
        <button
          type="button"
          data-dialog-default=""
          data-diagram-save=""
          disabled={!changed}
          onClick={() => onSave(code, text.trim())}
          className="button-outline rounded-md bg-fg px-3 py-1.5 text-[12.5px] font-medium text-bg outline-none transition-opacity hover:opacity-90 disabled:opacity-30 phone:min-h-[44px] phone:flex-1 phone:text-[15px] phone:leading-5"
        >
          Add to next message
        </button>
      }
    >
      <div className="flex flex-col gap-3 px-4 py-4 phone:min-h-full phone:px-3 phone:py-3">
        <div ref={correctCanvas} data-diagram-canvas="" style={CHROME} className="relative h-[46vh] shrink-0 overflow-hidden rounded-lg border border-border bg-panel-2/75 phone:h-auto phone:min-h-[220px] phone:flex-1">
          <MermaidWysiwyg
            code={code}
            onCodeChange={setCode}
            mermaid={sandboxedMermaid}
            accentColor="var(--color-accent)"
            panZoom
            onReady={(nextEditor, nextView) => {
              editor.current = nextEditor
              view.current = nextView
              nextView.on("toolChange", (tool) => setConnecting(tool === "connect"))
            }}
            style={{ position: "absolute", inset: 0, minHeight: 0 }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={TOOL} aria-label="Undo" title="Undo" disabled={!editor.current?.canUndo} onClick={() => editor.current?.undo()}><Undo2 size={13} /></button>
          <button type="button" className={TOOL} aria-label="Redo" title="Redo" disabled={!editor.current?.canRedo} onClick={() => editor.current?.redo()}><Redo2 size={13} /></button>
          {flowchart && <button type="button" className={TOOL} data-diagram-add="" onClick={() => view.current?.addNode()}><IconLabel icon={Plus}>Add shape</IconLabel></button>}
          {flowchart && <button type="button" className={`${TOOL} aria-pressed:border-accent aria-pressed:text-fg`} data-diagram-connect="" aria-pressed={connecting} onClick={() => view.current?.setTool(connecting ? "select" : "connect")}><IconLabel icon={Spline}>Connect</IconLabel></button>}
          <p className="min-w-0 text-[12px] text-muted phone:w-full">{hint}</p>
        </div>
        {rows.length > 0 && (
          <pre data-diagram-diff="" data-scroll-view="one" className="max-h-[14vh] shrink-0 overflow-auto rounded-md border border-border bg-panel-2/60 px-3 py-2 font-mono-keep text-[11.5px] leading-[17px]">
            {rows.map((row, i) => <div key={i} className={row.sign === "+" ? "text-success" : "text-danger"}>{`${row.sign} ${row.text}`}</div>)}
          </pre>
        )}
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={2}
          aria-label="Note"
          {...NO_AUTOFILL}
          placeholder="Add a note for the agent (optional)"
          className="w-full shrink-0 resize-none rounded-md border border-border bg-panel-2 px-3 py-2 text-[13px] text-fg outline-none placeholder:text-muted-60 focus:border-control-strong phone:text-[16px]"
        />
      </div>
    </Dialog>
  )
}
