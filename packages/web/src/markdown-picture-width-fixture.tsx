import { useState } from "react"
import { createRoot } from "react-dom/client"
import "./styles.css"
import { LinkedHtml } from "./components/LinkedHtml.tsx"
import { mdToHtml } from "./lib/markdown.ts"

// A Markdown picture in a column whose width the e2e test sets (markdownPictureWidth.e2e.test.ts): the
// copy it asks for follows its frame as the column grows, and never shrinks (lib/pictureWidth.ts).
type FixtureWindow = Window & { __setColumnWidth?: (px: number) => void }

const html = mdToHtml("A screenshot of the board:\n\n![the board](/fixture/board.png)\n")

function Fixture() {
  const [width, setWidth] = useState(320)
  ;(window as FixtureWindow).__setColumnWidth = setWidth
  return (
    <main style={{ width }} data-column>
      <LinkedHtml className="md-body" html={html} />
    </main>
  )
}

createRoot(document.getElementById("root")!).render(<Fixture />)
