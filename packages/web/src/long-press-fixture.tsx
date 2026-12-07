import { createRoot } from "react-dom/client"
import { initFont } from "./lib/font.ts"
import { useLongPress } from "./lib/longPress.ts"
import "./styles.css"

// ONE ROW ON lib/longPress.ts, alone: what a board row and a Projects row spread, with every tap and every
// hold recorded on `window.presses` for longPress.e2e.test.ts.
initFont()
const presses: string[] = []
;(window as unknown as { presses: string[] }).presses = presses

function Row() {
  const press = useLongPress(() => presses.push("hold"))
  return (
    <button type="button" data-long-press-row {...press} onClick={() => presses.push("tap")} className="m-4 h-14 w-[300px] rounded border border-border">
      Row
    </button>
  )
}

createRoot(document.getElementById("root")!).render(<Row />)
