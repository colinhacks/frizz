import { useState } from "react"
import { createRoot } from "react-dom/client"
import "./styles.css"
import { BlockImage } from "./components/ChatView.tsx"
import { LinkedHtml } from "./components/LinkedHtml.tsx"
import { learnImageSizes } from "./lib/imageSizes.ts"
import { mdToHtml } from "./lib/markdown.ts"

// A Markdown picture in a column whose width the e2e test sets (markdownPictureWidth.e2e.test.ts): the
// copy it asks for follows its frame as the column grows, and never shrinks (lib/pictureWidth.ts). A second
// picture, whose size the server read, sits far below: its box is reserved, so it waits until it is
// scrolled to. Below it, a tall portrait drawn as a BlockImage, whose box the 420px cap holds.
type FixtureWindow = Window & { __setColumnWidth?: (px: number) => void }

learnImageSizes({ "/fixture/sized.png": [1200, 800], "/fixture/portrait.png": [600, 1800] })
const html = mdToHtml("A screenshot of the board:\n\n![the board](/fixture/board.png)\n")
const below = mdToHtml("A picture of known size:\n\n![sized](/fixture/sized.png)\n")

function Fixture() {
  const [width, setWidth] = useState(320)
  ;(window as FixtureWindow).__setColumnWidth = setWidth
  return (
    <main style={{ width }} data-column>
      <LinkedHtml className="md-body" html={html} />
      <div style={{ height: 6000 }} />
      <section data-below>
        <LinkedHtml className="md-body" html={below} />
      </section>
      <div style={{ height: 6000 }} />
      <section data-below-block>
        <BlockImage path="/fixture/portrait.png" />
      </section>
    </main>
  )
}

createRoot(document.getElementById("root")!).render(<Fixture />)
