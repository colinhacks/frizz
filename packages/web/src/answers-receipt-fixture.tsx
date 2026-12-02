import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { AnswersCard } from "./components/AnswersCard.tsx"
import { TooltipProvider } from "./components/Tooltip.tsx"
import "./styles.css"

// Which answered card a reply's receipt jumps to (AnswersCard answeredCardFor), on a page laid out the
// way a transcript is: answered cards and replies in document order, inside a thread surface. The
// worker asked `next-step` twice, so two cards carry that id; a card for another question sits between
// the second one and its reply; the last reply has no card on the page; and another thread surface
// ABOVE this one holds a card with the same id.
function Card({ id, handle }: { id: string; handle: string }) {
  return (
    <div data-question-settled="" data-fixture-card={id} className="rounded-xl border border-border p-4 text-[13px]">
      <article data-settled-question="" data-question-handle={handle}>Answered: {id}</article>
    </div>
  )
}

const reply = (handle: string, answer: string) => [{ n: 1, answer, question: `Which ${handle}?`, handle }]

function Page() {
  return (
    <div className="mx-auto flex max-w-[640px] flex-col gap-4 p-6">
      <div data-thread-surface="other" className="flex flex-col gap-4">
        <Card id="other-thread" handle="next-step" />
      </div>
      <div data-thread-surface="this" className="flex flex-col gap-4">
        <Card id="first-ask" handle="next-step" />
        <AnswersCard sourceId="r1" answers={reply("next-step", "Ship it")} />
        <Card id="second-ask" handle="next-step" />
        <Card id="unrelated" handle="something-else" />
        <AnswersCard sourceId="r2" answers={reply("next-step", "Hold it")} />
        <AnswersCard sourceId="r3" answers={reply("gone", "Postgres")} />
      </div>
    </div>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <TooltipProvider>
      <Page />
    </TooltipProvider>
  </QueryClientProvider>,
)
