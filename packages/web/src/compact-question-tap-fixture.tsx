import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRoot } from "react-dom/client"
import type { RegisteredQuestionView } from "@frizz/shared"
import { CompactQuestionList, PhoneQuestionsContext } from "./components/PhoneQuestionCards.tsx"
import { installLocalFileLinkInterceptor } from "./lib/local-file-links.ts"
import { store } from "./store.ts"
import "./styles.css"

// A phone's compact question card with a local-file link in its text. A tap on the card opens the
// answer sheet at that question; a tap on the link must open the file and nothing else. The link is a
// span with the button role, not an anchor (lib/markdown.ts), so the card's guard has to name that role
// (colinhacks/frizz#250). components/compactQuestionTap.e2e.test.ts reads the two readouts below.
type FixtureWindow = Window & { __sheetOpenedAt?: string[]; __drawers?: () => (string | undefined)[] }
const w = window as FixtureWindow
w.__sheetOpenedAt = []
w.__drawers = () => store.drawers.map((d) => d.path)

const QUESTION: RegisteredQuestionView = {
  id: "qst_tap",
  askedAt: new Date().toISOString(),
  spec: {
    question: "Keep the plan in [`plans/rollout.md`](/fixture/plans/rollout.md), or move it to the notes folder?",
    kind: "question",
    options: [{ label: "Keep it", recommended: true }, { label: "Move it" }],
  },
} as RegisteredQuestionView

installLocalFileLinkInterceptor()
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <PhoneQuestionsContext.Provider value={{ numberOf: () => 1, open: (id) => w.__sheetOpenedAt!.push(id) }}>
      <main className="p-4">
        <CompactQuestionList questions={[QUESTION]} />
      </main>
    </PhoneQuestionsContext.Provider>
  </QueryClientProvider>,
)
