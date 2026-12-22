// THE THREAD-SURFACES CHUNK: everything that draws a thread's transcript or renders Markdown — the thread
// view and its sheets, the full-screen page, the file reader, the image viewer, the phone's thread sheet —
// reached only through components/lazySurfaces.tsx, so a board's first paint neither downloads nor
// evaluates it (nor marked and highlight.js, which only these need). See that file.
export { ThreadView } from "./ChatView.tsx"
export { SubAgentSheet } from "./SubAgentSheet.tsx"
export { ThreadDrawer } from "./ThreadDrawer.tsx"
export { BackgroundShellSheet, MonitorSheet } from "./BackgroundShellSheet.tsx"
export { TimerSheet } from "./TimerSheet.tsx"
export { StandaloneThreadPage, SidePane } from "./StandaloneThreadPage.tsx"
export { PageFeedbackPage } from "./PageFeedbackPage.tsx"
export { MarkdownDrawer } from "./MarkdownDrawer.tsx"
export { ChangelogDrawer, ChangelogView } from "./ChangelogDrawer.tsx"
export { LightboxHost } from "./Lightbox.tsx"
export { ThreadActionsSheet } from "./MobileThreadActionsSheet.tsx"
export { AsideAnswer, AsideSheet } from "./AsideAnswer.tsx"
export { QuestionsFeed } from "./QuestionsFeed.tsx"
