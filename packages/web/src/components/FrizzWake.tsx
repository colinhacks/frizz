// EVERY WAKE FRIZZ DELIVERS, rendered as frizz speaking rather than as the human's own words.
//
// Named for the whole family since 2026-08-19, when the last two members joined it: it was
// `GithubWakeCard` back when a review steer was the only thing it drew, and the name outlived the job by
// two features. What arrives here is any user turn the server flagged `wake` — a PR watcher's review
// activity, its status lines, a background shell that finished while nobody was awake, the Goal's
// repeating prompt, several of those held and sent as one delivery, and whatever the parsers below do
// not recognize.
//
// THE RULE THE WHOLE FILE FOLLOWS: a wake frizz composed ITSELF is a hairline, because it is one line of
// news about something outside the turn. A wake carrying prose someone else WROTE — a worker's own timer
// text, a message this build cannot parse — keeps the card, because a card is the shape with a body in
// it. The agent-facing trailer that frizz appends to its own messages is dropped in every case: it
// instructs the worker about its own registrations, and the human reading the transcript has none.
//
// The wake is recorded as an ordinary user turn (it is pasted into the worker's composer), so the chat
// rendered it in the right-justified bubble the human's messages wear — which claimed the
// operator had typed a message the PR watcher composed. This is the correction.
//
// It is a WAKE DIVIDER, not a card (maintainer 2026-07-31, after a gallery of ten alternatives). The diagnosis that picked
// this shape: the transcript already had one idiom for this class of event, and this was the only
// holdout. A background shell coming to rest, a Monitor timing out, a sub-agent finishing and a
// sub-agent reporting up all render as WakeDivider — and a PR-watcher wake is the same class, an external
// event the worker was waiting on that reached a notable state and re-invoked it. It alone still wore a
// full TranscriptCard, which is what made it read as a different, louder kind of thing than it is.
//
// Three defects went with the card and are gone with it: ~350px of dead air between a left-pinned title
// and a right-pinned ref; a p-4 inset wrapped around a SINGLE 20px line, when every other card in that
// shell has a body; and three marks on one row that all looked clickable (an underlined title, an
// accent ref, the corner glyph) with no hierarchy between them.
import { Fragment, useId, useRef, useState, type ReactNode } from "react"
import { AlarmClock, Bell, Bot, Eye, Github, Globe, Hourglass, MessageCircleOff, Power, Radio, RefreshCw, TerminalSquare } from "lucide-react"
import { LIMIT_STOP_NAME, isGithubWakeBacklog, isInjectedNoise, isWorkerOnlyWake, parseBoardWatchWake, type BoardWatchWake, parseThreadWatchWake, type ThreadWatchWake, parseCommandWatchWake, parseMonitorWake, type MonitorWake, parseGithubWakeSteer, parseInterruptEndedWake, isNetworkResumeWake, isRestartResumeWake, parseLimitAccountSwitchWake, parseLimitModelSwitchWake, parseLimitResumeWake, parseMergedWake, parseOwnWatchExpiredWake, parseParkWake, parsePrWatchExpiredWake, parsePrWatchGoneWake, parsePrWatchStateWake, parsePrWatchWake, parseQuestionsCancelledWake, parseRunWatchWake, type RunWatchWake, parseRecurringPrompt, parseShellDoneWake, parseTimerWake, safeGithubWakeUrl, stripWakeTrailer, threadMessagePeer, type CommandWatchWake, type GithubWakeSteer, type InterruptEndedSubAgent, type LimitWindow, type MergedWakePart, type ParkWake, type PrWatchStateWake, type PrWatchWake, type ShellDoneWake, type TimerWake } from "@frizz/shared"
import { commandWatchName } from "./AwaitingBackgroundCard.tsx"
import { useMermaidIslands } from "./CodexRichOutput.tsx"
import { TranscriptCard } from "./TranscriptCard.tsx"
import { RecurringPromptLine } from "./RecurringPromptLine.tsx"
import { VSpace } from "./rhythm.tsx"
import { DIVIDER_LINK, DividerHint, DividerQuotedTitle, WAKE_DIVIDER_NARROW_ONLY, WAKE_DIVIDER_WIDE_ONLY, WakeDivider } from "./WakeDivider.tsx"
import { SessionMessageLine } from "./SessionMessageLine.tsx"
import { Fold } from "./ui/Fold.tsx"
import { projectHref } from "../lib/base-path.ts"
import { threadLinkHref } from "./AppLink.tsx"
import { githubRefUrl } from "../lib/githubRef.ts"
import { runRefUrl } from "../lib/runWatch.ts"
import { wakeCardTitle } from "../lib/githubWakeCard.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { useInnerHtml } from "../lib/innerHtml.ts"

// ---- THE ROW LIST IS GONE (2026-08-13) -----------------------------------------------------------
// A burst used to hang one row per item under the divider — actor, kind, age, each its own permalink.
// Two things killed it, and they point the same way.
//
// IT DID NOT SCALE, and the case that broke it is the common one. The first park on a PR replays
// everything already sitting there, so a PR that has been open a while rendered its whole review history
// into a queue card: "For PRs that have been around for a long time, it's going to render like a hundred
// reviews, so let's hide all of that on the initial watcher registration" (maintainer 2026-08-13).
//
// AND NOBODY NEEDED IT HERE. The full detail still reaches the WORKER — every item, with its permalink
// and its read-the-inline-comments instruction, in the delivered steer — which is where it is acted on:
// "we could certainly surface all of those things to the agent quietly, just so the agent knows the
// history… the agent can kind of handle it itself". What the transcript owes a human is one line saying
// the watcher fired and roughly what landed, with the PR one click away. That is the divider.

// `at` is the DELIVERY's instant — when frizz pasted this wake into the composer — and it is what every
// hairline here dates itself by, with two exceptions that carry a better one of their own: a single
// review item dates by GitHub's clock (when the comment was filed, which is the news), and a timer by
// the instant it was set to fire.
export function FrizzWake({ steer: served, text, sourceId, at }: { steer?: GithubWakeSteer; text: string; sourceId?: string; at?: string }) {
  // SEVERAL WAKES IN ONE DELIVERY, before anything else: every parser below reads a wake from its own
  // first line, and a merged delivery's first line is the envelope's.
  const merged = parseMergedWake(text)
  if (merged) return <MergedWake parts={merged} sourceId={sourceId} at={at} />
  // A recurring prompt (either trigger) REPEATS by design — the same paragraph every few minutes on a
  // thread being driven by one — so it collapses to a single line rather than restating itself in full
  // down the transcript. Parsed from frizz's own trailer, defined beside the composer that writes it; a
  // non-match falls through to everything below, so no wake can lose its text to this.
  //
  // AFTER the merged split, and that order is load-bearing: the trailer is matched at the END of the
  // text, so a merged delivery whose LAST wake is the Goal's prompt ends in it too. Routed first (as
  // ChatView did until 2026-10-11), the whole delivery read as one Goal line and every wake held beside
  // it vanished from the transcript.
  const recurring = parseRecurringPrompt(text)
  if (recurring) return <RecurringPromptLine bump={recurring} sourceId={sourceId} at={at} />
  // THE WHOLE-DELIVERY WAKES, settled first and each on its own: none is ever a PART of a message, and
  // none shares anything with the GitHub grammar below.
  const shell = parseShellDoneWake(text)
  if (shell) return <ShellDoneDivider wake={shell} sourceId={sourceId} at={at} />
  const timer = parseTimerWake(text)
  if (timer) return <TimerDivider wake={timer} sourceId={sourceId} />
  const limit = parseLimitResumeWake(text)
  if (limit) return <LimitResumeDivider window={limit.window} sourceId={sourceId} at={at} />
  if (isNetworkResumeWake(text)) return <NetworkResumeDivider sourceId={sourceId} at={at} />
  if (isRestartResumeWake(text)) return <RestartResumeDivider sourceId={sourceId} at={at} />
  const switched = parseLimitModelSwitchWake(text)
  if (switched) return <LimitModelSwitchDivider capped={switched.capped} to={switched.to} sourceId={sourceId} at={at} />
  const accountSwitch = parseLimitAccountSwitchWake(text)
  if (accountSwitch) return <LimitAccountSwitchDivider window={accountSwitch.window} sourceId={sourceId} at={at} />
  const park = parseParkWake(text)
  if (park) return <ParkDivider wake={park} sourceId={sourceId} at={at} />
  const lapsed = parsePrWatchExpiredWake(text)
  if (lapsed) return <PrWatchExpiredDivider watchRef={lapsed.ref} sourceId={sourceId} at={at} />
  const gone = parsePrWatchGoneWake(text)
  if (gone) return <PrWatchExpiredDivider watchRef={gone.ref} sentence="Not found — watcher ended" sourceId={sourceId} at={at} />
  const run = parseRunWatchWake(text)
  if (run) return <RunWatchDividers wake={run} sourceId={sourceId} at={at} />
  const ownLapsed = parseOwnWatchExpiredWake(text)
  if (ownLapsed) return <OwnWatchExpiredDivider kind={ownLapsed.kind} sourceId={sourceId} at={at} />
  const command = parseCommandWatchWake(text)
  if (command) return <CommandWatchDivider wake={command} sourceId={sourceId} at={at} />
  const monitor = parseMonitorWake(text)
  if (monitor) return <MonitorDivider wake={monitor} sourceId={sourceId} at={at} />
  const board = parseBoardWatchWake(text)
  if (board) return <BoardWatchDivider wake={board} sourceId={sourceId} at={at} />
  const watched = parseThreadWatchWake(text)
  if (watched) return <ThreadWatchDivider wake={watched} sourceId={sourceId} at={at} />
  const interrupted = parseInterruptEndedWake(text)
  if (interrupted) return <InterruptEndedDivider agents={interrupted.agents} sourceId={sourceId} at={at} />
  // The ONE wake on the registered-question path frizz writes in its own voice. Its sibling — the human's
  // ANSWER — never reaches this component at all: it is written in the answers wire form, which Message
  // recognizes and draws as the human's own card before it ever asks whether frizz delivered the turn.
  const cancelled = parseQuestionsCancelledWake(text)
  if (cancelled) return <QuestionsCancelledDivider count={cancelled.count} sourceId={sourceId} at={at} />
  // ONE DELIVERY, UP TO THREE PARTS. A poll that saw CI flip, a label move AND a comment land composes
  // all of it into one message (prWatchWakeMessage), and each is its own event, so each gets its own
  // hairline. They render in the order the scheduler wrote them: verdict, PR state, review activity.
  const status = parsePrWatchWake(text)
  // The SERVER's parse wins, because it is the only one that cannot be a build behind the formatter
  // that wrote this text (see TranscriptMessage.wakeSteer). Parsing here is the fallback for a legacy
  // transcript or a server too old to send the field — it is also what this component did exclusively
  // until a steer grew two lines the shipped parsers had never seen and every open tab lost its divider.
  //
  // The COMBINED case is the one exception, and it is deliberate that the server does not serve it: the
  // steer's parser reads line 0 and nothing else, so a status line above it means no served steer — and
  // that is what keeps an already-open tab on an older bundle rendering the whole text rather than
  // silently dropping the CI verdict it would not know to draw. Here the status lines come off first
  // (each is exactly what `parsePrWatchWake` recognizes on its own) and the remainder is the steer.
  // The PR's own state moving is a THIRD part of the same delivery, on the same footing: its own line,
  // its own hairline, stripped from the steer's input like the status line beside it.
  const state = parsePrWatchStateWake(text)
  const steer = served ?? parseGithubWakeSteer(
    status || state ? text.split("\n").filter((line) => !parsePrWatchWake(line) && !parsePrWatchStateWake(line)).join("\n") : text,
  )
  // Neither part recognized — a legacy transcript, a timer or limit wake, a format this build predates —
  // still gets first-party chrome. Only the structured lines are lost, never the text. This one stays a
  // CARD: there is arbitrary prose to show, and a divider is a one-line shape.
  // NOT `self-end`: right-justification is the human's side of the conversation, and that placement is
  // most of what made a watcher notification read as something the operator sent.
  if (!steer && !status && !state) {
    return (
      <div data-frizz-msg={sourceId} data-frizz-wake className="min-w-0 max-w-[85%]">
        <TranscriptCard icon={Bell} label="Frizz">
          {/* The trailer comes off HERE too, so the file's rule ("dropped in every case") is true of the
              one branch that renders arbitrary text. The server strips it in the display projection and
              this is normally a no-op — but this branch exists precisely for a delivery the parsers
              missed, and that is exactly when the boilerplate used to reach the operator. */}
          <WakeProse text={stripWakeTrailer(text)} />
        </TranscriptCard>
      </div>
    )
  }
  if (status || state) {
    // ONE ELEMENT, AND A REAL STEP BETWEEN THE TWO HAIRLINES. This branch used to return a bare
    // fragment, which got both of them wrong at once. Every surface that stacks messages charges the
    // gap BETWEEN them itself — the queue card and the virtualized thread with an explicit VSpace, the
    // wake fixture with a container `gap` — so a fragment handed its two parts to that machinery as if
    // they were two separate messages: in a gapped container they were pushed a whole step further
    // apart than the hairlines they were nested in, and in a gap-less one they collapsed to the 8px
    // their own `my-1` margins leave, against the 22px every other pair of successive dividers stands
    // at. Three hairlines in a row therefore drew two different pitches — 40px then 26px — depending
    // only on which of them happened to arrive in one delivery (maintainer 2026-08-19, on a card whose
    // fold, CI verdict and review comment stacked exactly that way).
    //
    // A wrapper makes the delivery ONE block to whatever stacks it, and the VSpace inside it charges
    // the same STEP a message boundary would. The two parts are two events either way — the file's
    // whole premise — so the pitch between them must not say which delivery carried them.
    return (
      <div data-frizz-wake className="flex flex-col">
        {/* Only the FIRST part takes the sourceId: `data-frizz-msg` is the chat's per-message handle
            (scroll anchor, React key) and two rendered nodes must never claim one id. The parts render
            in the order the scheduler wrote them — CI verdict, then PR state, then review activity. */}
        {status && <PrWatchStatusDivider wake={status} sourceId={sourceId} at={at} />}
        {state && (
          <>
            {status && <VSpace />}
            <PrWatchStateDivider wake={state} sourceId={status ? undefined : sourceId} at={at} />
          </>
        )}
        {steer && (
          <>
            <VSpace />
            <GithubSteerDivider steer={steer} text={text} at={at} />
          </>
        )}
      </div>
    )
  }
  return <GithubSteerDivider steer={steer!} text={text} sourceId={sourceId} at={at} />
}

// ---- SEVERAL WAKES IN ONE DELIVERY ------------------------------------------------------------------
// The scheduler holds a thread's wakes and sends everything waiting for it as ONE message, each under a
// numbered heading (`mergedWakeMessage`). Each of those is still its own event, so each is drawn by
// whatever draws it arriving alone — a merged delivery must read exactly like the same wakes landing a
// second apart, which is the rule the server's `splitWakeDeliveries` already holds a coalesced record to.
//
// It did not, until 2026-10-11. The envelope had no parser, so the whole delivery fell to the fallback
// card below: both wakes' agent-facing bodies in a bordered box ("READ ITS OUTPUT AND CARRY ON", which
// fence to end in, which tool to call), under headings carrying the scheduler's internal reason strings
// ("awaiting park named 1 dead item(s)"). The lead and those headings are the envelope — written for a
// worker reading several things at once — and none of it is drawn.
//
// THE SPLIT IS HERE AND NOT IN THE SERVER'S FOLD, unlike the coalesced record's. A merged delivery to a
// worker that is mid-turn arrives as a QUEUED record, which the fold tracks as one object through its
// enqueue, its dequeue and its delivery attachment; cutting that into several messages would mean every
// one of those steps resolving a group. Drawing is the one place all three carriers meet.
function MergedWake({ parts, sourceId, at }: { parts: MergedWakePart[]; sourceId?: string; at?: string }) {
  // The trailer comes off each part, because the server's display projection is anchored to the END of
  // the delivery and so only ever reached the last one. And what the server drops when it arrives alone
  // is left out here: a fence correction is not a message (it marks the fence it refused instead), and
  // relay plumbing never was one.
  const shown = parts.map((part) => stripWakeTrailer(part.body)).filter((body) => !isWorkerOnlyWake(body) && !isInjectedNoise(body))
  if (!shown.length) return null
  return (
    // ONE element with a real STEP between its hairlines, for the reason the PR-watch branch below
    // spells out: every surface that stacks messages charges the gap between them itself, so a fragment
    // would hand these to it as separate messages in some containers and collapse them in others.
    <div data-frizz-wake="merged" className="flex flex-col">
      {shown.map((body, i) => (
        <Fragment key={i}>
          {i > 0 && <VSpace />}
          {/* Only the FIRST part takes the sourceId — two rendered nodes must never claim one id. */}
          <MergedWakePart body={body} sourceId={i === 0 ? sourceId : undefined} at={at} />
        </Fragment>
      ))}
    </div>
  )
}

// One part of a merged delivery. A message from another thread rides one when a usage limit held it
// (server scheduler.ts THE WALL HOLD), and it draws as the same line it draws arriving alone: the server
// projects a lone one to `sessionPeer` (transcript.ts userProjection), through the same threadMessagePeer.
function MergedWakePart({ body, sourceId, at }: { body: string; sourceId?: string; at?: string }) {
  const fromThread = threadMessagePeer(body)
  if (fromThread) return <SessionMessageLine peer={fromThread.peer} text={fromThread.body} sourceId={sourceId} at={at} />
  return <FrizzWake text={body} sourceId={sourceId} at={at} />
}

// A wake no structured parser matches can still carry Markdown — a list, a link, a fenced block.
function WakeProse({ text }: { text: string }) {
  const html = useMarkdownHtml(text)
  const inner = useInnerHtml(html)
  // A ```mermaid fence a wake quotes — a review comment's, say — is a diagram, as in the cards.
  const ref = useRef<HTMLDivElement>(null)
  const diagrams = useMermaidIslands(ref, html)
  return (
    <>
      <div ref={ref} className="md-body [overflow-wrap:anywhere]" dangerouslySetInnerHTML={inner} />
      {diagrams}
    </>
  )
}

// ---- THE FIRED-TIMER HAIRLINE, WHICH IS THE ONE THAT KEEPS A BODY -----------------------------------
// Every other wake here is frizz's own sentence about something outside the turn, and a hairline says all
// of it. This one carries the WORKER'S OWN prose — whatever it asked frizz to hand back at this instant —
// so a bare hairline would be the only place in the app that text has ever been rendered, and it would
// destroy it. The Goal prompt collapses to a bare label for a reason that does not reach here: its text
// is the ARMED text, still sitting legible and editable in the Goal panel (see RecurringPromptLine).
// A one-off's registration is gone the moment it delivers.
//
// So: the family's shape, with the body one click away (maintainer 2026-08-19, over both a card and a
// bare line). The TOGGLE is real — the two clickable dividers that came before this one expand ONE WAY
// and unmount — which is why `WakeDivider` grew `ariaExpanded`/`ariaControls` for it.
//
// The affordance rides the LABEL, not the icon, and that is deliberate: every wake divider's glyph says
// what KIND of event this is, and a fired alarm is an event. The two elision dividers wear a chevron
// glyph instead precisely because they stand for nothing that happened. "Click to expand" is spelled the
// way `MiddleRunsSummary` already spells it, so the transcript has one phrase for this and not two.
function TimerDivider({ wake, sourceId }: { wake: TimerWake; sourceId?: string }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      <WakeDivider
        icon={AlarmClock}
        marker="timer"
        // The timer's OWN instant, not the delivery's: the exact reading on hover is the only thing that
        // says WHICH timer this was when several were armed at once.
        at={wake.at}
        onClick={() => setOpen((v) => !v)}
        ariaExpanded={open}
        ariaControls={bodyId}
        ariaLabel={`${open ? "Collapse" : "Expand"} the text this timer handed back`}
      >
        <span className="shrink-0">Timer</span>
        <DividerHint open={open} />
      </WakeDivider>
      {/* The same ruled aside the reasoning disclosure uses, and PLAIN pre-wrapped text rather than
         markdown: this is what the worker typed into `frizzctl timer`, and rendering it as markdown
         would restyle a sentence that was never written as any.
         Flush LEFT, unlike the reasoning aside this borrows its rule from: that one indents to sit
         under its own left-flush label, and this divider's label is centred, so 5px of inset would be
         aligned to nothing. The transcript's own edge is the only reference on the row. */}
      <Fold open={open} id={bodyId}>
        <div className="pt-1.5">
          <div className="whitespace-pre-wrap border-l border-border/70 pl-3 text-[13px] text-muted [overflow-wrap:anywhere]">
            {wake.prompt}
          </div>
        </div>
      </Fold>
    </div>
  )
}

// ---- THE PARK-INTEGRITY HAIRLINES ------------------------------------------------------------------
// A declared wait that ran out, or one whose work finished. Both are the same class as every other
// divider in this file — an external event the worker was waiting on reached a notable state and
// re-invoked it — and they belong to the family for the same reason a shell finishing does.
//
// They arrived as CARDS until 2026-08-24, printing their whole body: which tool to call, which fence to
// write, "end in ```done or ask a ```question". None of that is addressed to the reader (maintainer). What IS theirs is the one line of news plus, on
// the expired one, WHICH items are still outstanding — so the item list is the disclosure and the
// instruction paragraph is dropped, exactly as the timer's agent-facing trailer is.
// `Hourglass` deliberately, and it is NOT borrowed from the limit-resume line below: the hourglass is
// already this app's mark for a parked thread — the rail's Snoozed band wears it — so a park ending is
// exactly what it should draw. The limit line is the one that shares it.
// QUESTIONS TAKEN AWAY, not answered: the thread went autonomous while registrations were still open, so
// they were cancelled wholesale and nobody is coming. One line, because that is the whole of the news and
// the instruction that rides with it to the worker ("decide it yourself") is not addressed to the reader.
function QuestionsCancelledDivider({ count, sourceId, at }: { count: number; sourceId?: string; at?: string }) {
  const news = `${count} question${count === 1 ? "" : "s"} cancelled`
  const why = ` — the worker decides ${count === 1 ? "it" : "them"} itself`
  return (
    <WakeDivider icon={MessageCircleOff} sourceId={sourceId} marker="event" ariaLabel={`${news}${why}`} at={at}>
      <span className="min-w-0 truncate">
        {news}
        <span className={WAKE_DIVIDER_WIDE_ONLY}>{why}</span>
      </span>
    </WakeDivider>
  )
}

function ParkDivider({ wake, sourceId, at }: { wake: ParkWake; sourceId?: string; at?: string }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  // Terse, because every sibling on this rule is ("PR merged on …", "Background task «…» finished"). The
  // first draft read "The declared wait is over — its work finished" and was the longest line on the
  // page by half again.
  const news = wake.kind === "expired" ? "Wait expired" : "Wait over"
  const why = wake.kind === "expired" ? " — nothing resolved" : " — its work finished"
  // The clause explains the news and is the first thing a narrow row gives up (WAKE_DIVIDER_WIDE_ONLY).
  const sentence = (
    <span className="min-w-0 truncate">
      {news}
      <span className={WAKE_DIVIDER_WIDE_ONLY}>{why}</span>
    </span>
  )
  // No disclosure without items: an empty aside is a control that opens onto nothing.
  if (!wake.items.length) {
    return (
      <WakeDivider icon={Hourglass} sourceId={sourceId} marker="event" ariaLabel={`${news}${why}`} at={at}>
        {sentence}
      </WakeDivider>
    )
  }
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      <WakeDivider
        icon={Hourglass}
        marker="event"
        at={at}
        onClick={() => setOpen((v) => !v)}
        ariaExpanded={open}
        ariaControls={bodyId}
        ariaLabel={`${open ? "Collapse" : "Expand"} what this wait named`}
      >
        {sentence}
        <DividerHint open={open} />
      </WakeDivider>
      <Fold open={open} id={bodyId}>
        <div className="pt-1.5">
          <div className="whitespace-pre-wrap border-l border-border/70 pl-3 text-[13px] text-muted [overflow-wrap:anywhere]">
            {wake.items.join("\n")}
          </div>
        </div>
      </Fold>
    </div>
  )
}

// A registered watcher whose own `for:` ran out. One line, and the ref is the only thing on it a reader
// can act on — so it is the link, the same muted underline every other divider's link wears. A watcher
// that settled because GitHub stopped resolving its ref (`prWatchGoneWakeMessage`) is the same ending for
// a different reason, so it is the same line with its own sentence.
//
// STATE FIRST, ref second, like the status line below ("PR merged on …"). It read "Watcher on
// nubjs/nub#777 expired" until 2026-10-11, which put the one word of news at the end of a label that
// clips from the right: on a narrow row it said a watcher existed and stopped before saying it had lapsed.
function PrWatchExpiredDivider({ watchRef, sentence = "Watcher expired", sourceId, at }: { watchRef: string; sentence?: string; sourceId?: string; at?: string }) {
  const url = githubRefUrl(watchRef) ?? runRefUrl(watchRef)
  const label = `${sentence} on ${watchRef}`
  return (
    <WakeDivider icon={Github} sourceId={sourceId} marker="event" ariaLabel={label} at={at}>
      <DividerSentenceOnRef sentence={sentence}>
        {url
          ? <a href={url} target="_blank" rel="noreferrer" className={DIVIDER_LINK}><RefText value={watchRef} /></a>
          : <RefText value={watchRef} />}
      </DividerSentenceOnRef>
    </WakeDivider>
  )
}

// ---- THE WORKFLOW RUN HAIRLINES (`frizzctl watch-run`, 2026-11-27) ----------------------------------
// One per part of the wake, in the order the scheduler wrote them (a hold, then red jobs, or the end),
// each the wake's own header detail ("CI #41 PASSED", "Release on npm #20 is WAITING on the npm
// environment for a reviewer's approval"), linked to the run. The detail already names the workflow and
// run number, so the ref, which is long and says less, is left to the link.
function RunWatchDividers({ wake, sourceId, at }: { wake: RunWatchWake; sourceId?: string; at?: string }) {
  const url = runRefUrl(wake.ref)
  return (
    <>
      {wake.parts.map((part, i) => (
        <WakeDivider key={i} icon={Github} sourceId={i === 0 ? sourceId : undefined} marker="github" at={at} ariaLabel={url ? undefined : `${part.detail} — ${wake.ref}`}>
          <span className="min-w-0 truncate">
            {url ? <a href={url} target="_blank" rel="noreferrer noopener" className={DIVIDER_LINK}>{part.detail}</a> : part.detail}
          </span>
        </WakeDivider>
      ))}
    </>
  )
}

// `{sentence} on {ref}` with the REF rigid and the sentence the part that clips. As one truncating span
// the label lost its tail first, and the tail is the ref: `New comment from @co…`, `Watcher expired on
// #…` — the one link on the line, and the only thing saying which PR. A gap-less nested flex, with the
// space before `on` kept as a real word space (`whitespace-pre`; a flex item drops a leading one), so the
// unclipped line is the sentence it always was, to the pixel.
function DividerSentenceOnRef({ sentence, children }: { sentence: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center">
      <span className="min-w-0 truncate">{sentence}</span>
      <span className="shrink-0 whitespace-pre"><On /> {children}</span>
    </span>
  )
}

// The ` on` between a PR line's news and its ref, which a narrow row drops: `CI failed #761`, `Review
// comment #587`. The kind and the number are the line; on a row with 20 characters to spend, the
// preposition is three of them.
function On() {
  return <span className={WAKE_DIVIDER_WIDE_ONLY}> on</span>
}

// `owner/repo#N` as a divider draws it: whole where there is room, and `#N` on a narrow row. The number
// is what a reader matches by eye and the link under it still goes to the full ref; `nubjs/nub` is half
// the label's width on a row that has 20 characters to spend, and what it would push out is the number.
function RefText({ value }: { value: string }) {
  const hash = value.lastIndexOf("#")
  if (hash <= 0) return <>{value}</>
  return (
    <>
      <span className={WAKE_DIVIDER_WIDE_ONLY}>{value.slice(0, hash)}</span>
      {value.slice(hash)}
    </>
  )
}

// The same lapse on one of the worker's OWN waits — a `frizzctl watch` on a background shell or a
// sub-agent whose `for:` ran out. It names the KIND and not the target: the target is a runtime id
// (`bzvtnt3ig`), the handle a worker writes on a fence and nothing a reader correlates by eye, which is
// the reason the shell-finished line below never draws one either. The glyph is the subject's own, as
// it is on the PR line above — the terminal every shell divider wears, the bot every sub-agent one does.
function OwnWatchExpiredDivider({ kind, sourceId, at }: { kind: "shell" | "agent"; sourceId?: string; at?: string }) {
  // State first, like the PR one above — and on a narrow row the glyph alone says which kind of wait.
  const what = ` on a ${kind === "agent" ? "sub-agent" : "background shell"}`
  return (
    <WakeDivider icon={kind === "agent" ? Bot : TerminalSquare} sourceId={sourceId} marker="event" ariaLabel={`Watch expired${what}`} at={at}>
      <span className="min-w-0 truncate">
        Watch expired
        <span className={WAKE_DIVIDER_WIDE_ONLY}>{what}</span>
      </span>
    </WakeDivider>
  )
}

// ---- THE COMMAND-WATCH HAIRLINE ------------------------------------------------------------------
// A `frizzctl monitor` settling: a check exited 0, its `for` ran out, or Frizz stopped running it.
// The same class of event as a shell finishing, named the way the board's row names the watch — its
// command, paths cut (commandWatchName) — under the glyph that row wears. Until 2026-10-14 it had no
// parser and arrived as the raw-prose card, printing its closing instructions to the worker ("Carry on
// with whatever you were waiting on it for", "register it again with `frizzctl monitor add`") at
// the operator. What the reader IS owed — the whole command, when it passed, what its check printed, why
// Frizz stopped it — is the disclosure, the way the park divider keeps its item list.
function CommandWatchDivider({ wake, sourceId, at }: { wake: CommandWatchWake; sourceId?: string; at?: string }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  // "stopped" rather than "cancelled": the word the sub-agent and shell dividers already use for a run
  // something else ended. Narrow it is "Halted", the word the row has room for: beside "expand" and a
  // "just now" the news keeps 48px at 390px, and "Stopped" took 51 (2026-12-10, frizzWake.e2e narrowCut).
  const outcome = wake.kind === "cancelled" ? "stopped" : wake.kind
  const narrow = wake.kind === "cancelled" ? "Halted" : `${outcome.charAt(0).toUpperCase()}${outcome.slice(1)}`
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      <WakeDivider
        icon={RefreshCw}
        marker="event"
        at={at}
        onClick={() => setOpen((v) => !v)}
        ariaExpanded={open}
        ariaControls={bodyId}
        ariaLabel={`${open ? "Collapse" : "Expand"} how this monitor ended`}
      >
        {/* Narrow, the outcome alone — `Passed · expand · 3h ago`. Between two 50px rules on a 390px
            column the label keeps 48px for its news once the hint and a "just now" are drawn, which
            squeezed the command's name to an empty «»; the glyph says what kind of thing passed, and
            the command is the disclosure's first line. */}
        <span className={`min-w-0 truncate ${WAKE_DIVIDER_NARROW_ONLY}`}>{narrow}</span>
        <span className={`flex min-w-0 items-center gap-1 ${WAKE_DIVIDER_WIDE_ONLY}`}>
          <DividerQuotedTitle lead="Monitor" title={commandWatchName(wake.command)} tail={wake.kind === "cancelled" ? "stopped by Frizz" : outcome} />
        </span>
        <DividerHint open={open} />
      </WakeDivider>
      {/* The same ruled aside as the timer's and the park's, and plain text like theirs: the command
         and what it printed in the mono they were written in, the sentence between them in prose. */}
      <Fold open={open} id={bodyId}>
        <div className="pt-1.5">
          <div className="flex flex-col gap-1.5 border-l border-border/70 pl-3 text-[13px] text-muted [overflow-wrap:anywhere]">
            <div className="whitespace-pre-wrap font-mono text-[12px]">{wake.command}</div>
            <div>{wake.summary}</div>
            {wake.output !== undefined && <div className="whitespace-pre-wrap font-mono text-[12px]">{wake.output}</div>}
          </div>
        </div>
      </Fold>
    </div>
  )
}

// ---- THE MONITOR HAIRLINE --------------------------------------------------------------------------
// A `frizzctl monitor add --persistent` (2026-11-02): a script the server keeps running, every line it prints a wake. Its
// EVENTS are the news, so an event's hairline names the monitor and how many lines it printed, and the
// lines themselves are the disclosure — the reader opens it to see what the worker was woken with. Its
// ENDINGS (the script exited, its time ran out, Frizz or the human stopped it) read like a command watch's, under the
// same broadcast glyph its board row wears. The trailer — how to drop it, how to register it again — is
// addressed to the worker and never drawn.
function MonitorDivider({ wake, sourceId, at }: { wake: MonitorWake; sourceId?: string; at?: string }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const lines = `${wake.count} line${wake.count === 1 ? "" : "s"}`
  // The narrow row keeps the news alone, the command watch's reason: the label would be squeezed to «».
  const outcome = wake.kind === "event" ? lines
    : wake.kind === "exited" ? "Ended"
    : wake.kind === "expired" ? "Expired"
    : "Halted" // "Stopped" is 3px past the 48px a 390px row keeps (CommandWatchDivider)
  const tail = wake.kind === "event" ? lines
    : wake.kind === "exited" ? "ended"
    : wake.kind === "expired" ? "expired"
    : wake.by === "human" ? "stopped by you"
    : "stopped by Frizz"
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      <WakeDivider
        icon={Radio}
        marker="event"
        at={at}
        onClick={() => setOpen((v) => !v)}
        ariaExpanded={open}
        ariaControls={bodyId}
        ariaLabel={`${open ? "Collapse" : "Expand"} ${wake.kind === "event" ? "what this monitor printed" : "how this monitor ended"}`}
      >
        <span className={`min-w-0 truncate ${WAKE_DIVIDER_NARROW_ONLY}`}>{outcome}</span>
        <span className={`flex min-w-0 items-center gap-1 ${WAKE_DIVIDER_WIDE_ONLY}`}>
          <DividerQuotedTitle lead="Monitor" title={wake.label ?? commandWatchName(wake.command ?? wake.id)} tail={tail} />
        </span>
        <DividerHint open={open} />
      </WakeDivider>
      <Fold open={open} id={bodyId}>
        <div className="pt-1.5">
          <div className="flex flex-col gap-1.5 border-l border-border/70 pl-3 text-[13px] text-muted [overflow-wrap:anywhere]">
            {wake.command !== undefined && <div className="whitespace-pre-wrap font-mono text-[12px]">{wake.command}</div>}
            <div>{wake.summary}</div>
            {wake.output !== undefined && <div className="whitespace-pre-wrap font-mono text-[12px]">{wake.output}</div>}
          </div>
        </div>
      </Fold>
    </div>
  )
}

// ---- THE WATCH HAIRLINES ---------------------------------------------------------------------------
// A `frizzctl watch-board` (2026-12-07) or `frizzctl watch-thread` (2026-12-10): an orchestrator thread
// following a board, or one other thread, woken when a thread there changes for the human, and once more
// when the watch runs out. The board watch's formatters stayed in packages/server with no parser in
// @frizz/shared until 2026-12-08, so every wake fell through to the raw-prose card and dumped its
// `frizzctl thread` / `frizzctl steer` / `frizzctl watch-board drop` instructions at the operator.
//
// A change is an expandable hairline that names the thread and says in the reader's words what it did:
// `«Fix the resolver cache» asked you a question`, `You answered npm-otp on «Cut the 0.8.2 release»`. One
// word beside the title (`Rested: «…»`, `«…» +1`) said nothing anyone could act on (maintainer
// 2026-12-10). Clicking opens each changed thread as a link, the whole of what changed and the first line of
// its newest message, and none of the commands addressed to the worker. The age stays off a narrow row,
// where the title needs the room.

/** One reading of a watch change: words before the thread's title, after it, or both. */
type WatchPhrase = { lead?: string; tail?: string }

/** What a watched thread did, from the server's detail (`watchChangeClauses` joined with "; "), for a
 *  wide row and a narrow one. Both are short on purpose: a narrow row keeps its phrase to about 65px and a
 *  wide one to about 120px, so the title beside it keeps about 90px on a 390px phone and on the narrowest
 *  desktop column, where "Click to expand" and the age take the rest. The headline is the clause that
 *  matters most to the human: a stuck thread first, then a rest and what it waits on, then what the human
 *  did. */
function watchNews(detail: string): { wide: WatchPhrase; narrow: WatchPhrase } {
  const said = (wide: string, narrow = wide) => ({ wide: { tail: wide }, narrow: { tail: narrow } })
  const clauses = detail.replace(/\.$/, "").split("; ")
  const head = clauses.find((c) => c.startsWith("is stuck: ")) ?? clauses[0] ?? ""
  if (head.startsWith("came to rest") || head.startsWith("is stuck: ")) {
    // What a rest waits on, or why a stuck thread stopped, follows the clause's first colon.
    const why = head.slice(head.indexOf(": ") + 2).replace(/^it /, "")
    const asks = why.match(/^asks (a question|\d+ questions)/)
    const steps = why.match(/^hands over (a step|\d+ steps)/)
    if (why.startsWith("waits on a permission prompt")) return said("needs approval", "needs you")
    if (why.startsWith("waits on a native question")) return said("asked a question", "asked you")
    if (asks) return said(`asked ${asks[1]}`, "asked you")
    if (steps) return said(`handed you ${steps[1]}`, "needs you")
    if (why.startsWith(`stopped on ${LIMIT_STOP_NAME.plan}`)) return said("has no active plan", "has no plan")
    if (why.startsWith(`stopped on ${LIMIT_STOP_NAME.unknown}`)) return said("hit a usage limit", "hit a limit")
    if (why.startsWith("stopped mid-turn")) return said("stopped mid-turn", "crashed")
    if (why.startsWith("stopped on a provider error")) return said("hit an error", "errored")
    if (why.includes("refused its sign-in")) return said("was signed out", "signed out")
    if (why.startsWith("signed off done")) return said("signed off done", "is done")
    if (why.startsWith("handed off to its parent")) return said("reported back", "reported")
    if (why.startsWith("handed off a report")) return said("sent a report", "reported")
    if (why.startsWith("parked")) return said("is parked")
    if (why.startsWith("rested on its fence alone")) return said("had nothing new", "rested")
    return said("came to rest", "rested")
  }
  const questions = clauses.filter((c) => c.startsWith("new question ")).length
  if (questions) return said(`asked ${questions === 1 ? "a question" : `${questions} questions`}`, "asked you")
  const steps = head.match(/^handed the human (a step|\d+ steps)/)
  if (steps) return said(`handed you ${steps[1]}`, "needs you")
  // What the human did has the human as its subject, so its words go before the title.
  if (head.startsWith("the human answered")) return { wide: { lead: "You answered" }, narrow: { lead: "Answered" } }
  if (head.startsWith("the human dismissed")) return { wide: { lead: "You dismissed" }, narrow: { lead: "You dismissed" } }
  if (head.startsWith("the human wrote")) return { wide: { lead: "You wrote to" }, narrow: { lead: "Messaged" } }
  if (head.startsWith("the human ticked")) return said("step ticked")
  if (head.startsWith("it was snoozed")) return said("was snoozed", "snoozed")
  if (head.startsWith("its snooze was lifted")) return said("woke early")
  if (head.startsWith("was marked done")) return said("was marked done", "marked done")
  if (head.startsWith("was reopened")) return said("was reopened", "reopened")
  return said("changed")
}

/** A watch change's two readings, one shown at a time by the row's width. */
function WatchNewsLabel({ title, narrow, wide, note }: { title: string; narrow: WatchPhrase; wide: WatchPhrase; note?: string }) {
  return (
    <>
      <span className={`flex min-w-0 items-center gap-1 ${WAKE_DIVIDER_NARROW_ONLY}`}>
        <DividerQuotedTitle lead={narrow.lead} title={title} tail={narrow.tail} leadStays />
      </span>
      <span className={`flex min-w-0 items-center gap-1 ${WAKE_DIVIDER_WIDE_ONLY}`}>
        <DividerQuotedTitle lead={wide.lead} title={title} tail={wide.tail} note={note} leadStays />
      </span>
    </>
  )
}

function BoardWatchDivider({ wake, sourceId, at }: { wake: BoardWatchWake; sourceId?: string; at?: string }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  if (wake.kind === "expired") {
    const label = wake.all ? "Board watch expired on every board" : wake.board ? `Board watch expired on ${wake.board}` : "Board watch expired"
    return (
      <WakeDivider icon={Eye} sourceId={sourceId} marker="event" ariaLabel={label} at={at} ageWideOnly>
        <span className={`min-w-0 truncate ${WAKE_DIVIDER_WIDE_ONLY}`}>{label}</span>
        <span className={`flex min-w-0 items-center ${WAKE_DIVIDER_NARROW_ONLY}`}>
          <span className="min-w-0 truncate">{wake.all ? "Every board" : wake.board ? `${wake.board} board` : "Board"}</span>
          <span className="shrink-0">&nbsp;unwatched</span>
        </span>
      </WakeDivider>
    )
  }
  const first = wake.items[0]!
  const news = watchNews(first.detail)
  const more = wake.count - 1
  const boardSlug = wake.project ?? wake.board
  // Several threads name the first and how many more, and one board's wake names that board on a wide
  // row; what each did, and each one's board on a wake from every board, is in the fold.
  const several = { tail: `and ${more} more` }
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      <WakeDivider
        icon={Eye}
        marker="event"
        at={at}
        ageWideOnly
        onClick={() => setOpen((v) => !v)}
        ariaExpanded={open}
        ariaControls={bodyId}
        ariaLabel={`${open ? "Collapse" : "Expand"} board watch update on ${wake.all ? "every board" : wake.board}`}
      >
        {more === 0 ? (
          <WatchNewsLabel title={first.title} narrow={news.narrow} wide={news.wide} />
        ) : (
          <WatchNewsLabel title={first.title} narrow={several} wide={several} note={wake.all ? undefined : `on ${wake.board}`} />
        )}
        <DividerHint open={open} wideOnly />
      </WakeDivider>
      <Fold open={open} id={bodyId}>
        <div className="pt-1.5">
          <div className="flex flex-col gap-2 border-l border-border/70 pl-3 text-[13px] text-muted [overflow-wrap:anywhere]">
            {wake.items.map((item) => (
              <div key={item.slug} className="flex flex-col gap-0.5">
                <div>
                  <a href={`${projectHref(item.project ?? boardSlug)}/thread/${item.slug}`} className={`font-medium text-fg/85 ${DIVIDER_LINK}`}>{item.title}</a>
                  {wake.all && item.project ? <span className="text-muted/70">{` (${item.project})`}</span> : null}
                  {` — ${item.detail}`}
                </div>
                {item.quote && <div className="text-[12px] text-muted/80">{item.quote}</div>}
              </div>
            ))}
          </div>
        </div>
      </Fold>
    </div>
  )
}

function ThreadWatchDivider({ wake, sourceId, at }: { wake: ThreadWatchWake; sourceId?: string; at?: string }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  if (wake.kind !== "changes") {
    const expired = wake.kind === "expired"
    return (
      <WakeDivider icon={Eye} sourceId={sourceId} marker="event" ariaLabel={`${expired ? "Thread watch expired on" : "Watched thread deleted:"} ${wake.title}`} at={at} ageWideOnly>
        <WatchNewsLabel
          title={wake.title}
          narrow={{ tail: expired ? "unwatched" : "deleted" }}
          wide={expired ? { lead: "Thread watch expired on" } : { lead: "Watched thread", tail: "was deleted" }}
        />
      </WakeDivider>
    )
  }
  const news = watchNews(wake.detail)
  const href = wake.project ? `${projectHref(wake.project)}/thread/${wake.slug}` : threadLinkHref(wake.slug)
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      <WakeDivider
        icon={Eye}
        marker="event"
        at={at}
        ageWideOnly
        onClick={() => setOpen((v) => !v)}
        ariaExpanded={open}
        ariaControls={bodyId}
        ariaLabel={`${open ? "Collapse" : "Expand"} thread watch update on ${wake.title}`}
      >
        <WatchNewsLabel title={wake.title} narrow={news.narrow} wide={news.wide} />
        <DividerHint open={open} wideOnly />
      </WakeDivider>
      <Fold open={open} id={bodyId}>
        <div className="pt-1.5">
          <div className="flex flex-col gap-0.5 border-l border-border/70 pl-3 text-[13px] text-muted [overflow-wrap:anywhere]">
            <div>
              <a href={href} className={`font-medium text-fg/85 ${DIVIDER_LINK}`}>{wake.title}</a>
              {wake.project ? <span className="text-muted/70">{` (${wake.project})`}</span> : null}
              {` — ${wake.detail}`}
            </div>
            {wake.quote && <div className="text-[12px] text-muted/80">{wake.quote}</div>}
          </div>
        </div>
      </Fold>
    </div>
  )
}

// ---- THE INTERRUPT HAIRLINES ---------------------------------------------------------------------
// "Interrupt and send" ends every background sub-agent with the turn it preempts, and the runtime says
// nothing about it, so Frizz tells the worker which ones died. The reader's half of that is the names:
// the note's lead and its closing paragraph ("check what each left behind … re-dispatch it") are
// addressed to the worker and are not drawn.
//
// ONE HAIRLINE PER CHILD, the way each child's own completion is drawn, and in its words: "stopped" is
// what the sub-agent completion divider says of a killed child. A count with the names behind a
// disclosure was the first draft, and it could not be read on a phone: between two 50px rules at 390px
// the hint and the age leave the news about 50px, which cut "3 sub-agents stopped" to "3 STO…". One line
// per child keeps its name, the one part that says WHICH, at every width.
function InterruptEndedDivider({ agents, sourceId, at }: { agents: InterruptEndedSubAgent[]; sourceId?: string; at?: string }) {
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      {agents.map((agent, i) => (
        <Fragment key={i}>
          {i > 0 && <VSpace />}
          <WakeDivider icon={Bot} marker="event" ariaLabel={`Sub-agent ${agent.label} stopped by the interrupt`} at={at}>
            {/* "by the interrupt" is the explanation, and the first thing a narrow row gives up. */}
            <DividerQuotedTitle lead="Sub-agent" title={agent.label} tail="stopped" note="by the interrupt" />
          </WakeDivider>
        </Fragment>
      ))}
    </div>
  )
}

// ---- THE USAGE-LIMIT RESUME HAIRLINE -----------------------------------------------------------------
// The counterpart to the amber pause card, and deliberately much quieter than it. The PAUSE is the
// notable state — the turn was cut off mid-work and the human may want to act — and it keeps its card.
// This is only "the window rolled and the thread is going again", which is one line of news (maintainer
// 2026-08-19). The agent-facing half of the sentence, "Continue exactly where you left off", is dropped
// like every other trailer here: it is an instruction to the worker, and the human has nothing to
// continue.
function LimitResumeDivider({ window, sourceId, at }: { window: LimitWindow; sourceId?: string; at?: string }) {
  // An ended plan has no window to reset: the account was renewed, or the refusal was a passing one.
  if (window === "plan") {
    return (
      <WakeDivider icon={Hourglass} sourceId={sourceId} marker="limit-resume" ariaLabel="Account accepted again — resuming" at={at}>
        <span className="min-w-0 truncate">
          Account accepted<span className={WAKE_DIVIDER_WIDE_ONLY}> again — resuming</span>
        </span>
      </WakeDivider>
    )
  }
  const which = window === "weekly" ? "Weekly usage limit" : window === "session" ? "Session usage limit" : "Usage limit"
  const label = `${which} reset — resuming`
  // Narrow: `Weekly limit reset`. Which window is the news; that it is a USAGE limit, and that the
  // thread resumes, are what the hourglass and the next line of the transcript already say.
  const named = window === "weekly" ? "Weekly" : window === "session" ? "Session" : null
  return (
    <WakeDivider icon={Hourglass} sourceId={sourceId} marker="limit-resume" ariaLabel={label} at={at}>
      <span className="min-w-0 truncate">
        {named ? <>{named}<span className={WAKE_DIVIDER_WIDE_ONLY}> usage</span> limit</> : which} reset
        <span className={WAKE_DIVIDER_WIDE_ONLY}> — resuming</span>
      </span>
    </WakeDivider>
  )
}

// Anthropic's API answers this network again (scheduler evalNetworkBlocks). The amber card above it
// carried the interruption; this line says only that it ended and the thread picked up. Narrow:
// `Anthropic reachable`, as the limit's line drops its "— resuming".
function NetworkResumeDivider({ sourceId, at }: { sourceId?: string; at?: string }) {
  return (
    <WakeDivider icon={Globe} sourceId={sourceId} marker="network-resume" ariaLabel="Anthropic reachable again — resuming" at={at}>
      <span className="min-w-0 truncate">
        Anthropic reachable<span className={WAKE_DIVIDER_WIDE_ONLY}> again — resuming</span>
      </span>
    </WakeDivider>
  )
}

// The machine went down mid-turn and Frizz brought the thread back once it was up (scheduler evalCutOffs).
// No card above it: the Stalled row was the only sign, so this line says both halves. Narrow:
// `Machine restarted`, as the network's line drops its "— resuming".
function RestartResumeDivider({ sourceId, at }: { sourceId?: string; at?: string }) {
  return (
    <WakeDivider icon={Power} sourceId={sourceId} marker="restart-resume" ariaLabel="Machine restarted mid-turn — resuming" at={at}>
      <span className="min-w-0 truncate">
        Machine restarted<span className={WAKE_DIVIDER_WIDE_ONLY}> mid-turn — resuming</span>
      </span>
    </WakeDivider>
  )
}

// The MODEL-SCOPED cap's other answer, and the reason it cannot borrow the hairline above: nothing
// reset. The cap is still standing and frizz moved the thread onto the next model down instead, so the
// line names BOTH models — the second one is what the composer's selector now reads, and this is the
// only place the transcript says why it changed.
//
// TERSER THAN THE STEER IT IS DRAWN FROM, and the narrow width is why. "Fable 5 limit reached —
// restarted on Opus" truncates at 420px to "…RESTARTED ON …", losing the destination — the one word
// the line exists to carry. This wording is shorter than the resume hairline beside it, so it survives
// intact at every width the drawer renders at.
function LimitModelSwitchDivider({ capped, to, sourceId, at }: { capped: string; to: string; sourceId?: string; at?: string }) {
  const label = `${capped} limit — switched to ${to}`
  return (
    <WakeDivider icon={Hourglass} sourceId={sourceId} marker="limit-model-switch" ariaLabel={label} at={at}>
      {/* BOTH names at every width, which is the rule this line was written to (see above). Between two
          50px rules on a phone the sentence clips before its second model, so the narrow reading keeps
          the names and trades the words between them for an arrow: `Fable 5 → Opus`. */}
      <span className="min-w-0 truncate">
        {capped}
        <span className={WAKE_DIVIDER_WIDE_ONLY}> limit — switched to </span>
        <span className={WAKE_DIVIDER_NARROW_ONLY}> → </span>
        {to}
      </span>
    </WakeDivider>
  )
}

// The account helper's answer to a limit: the cap still stands on the account the thread hit it on, and
// the operator's account helper moved the provider to another of their accounts. It names no account, as the steer names none
// (the label is the helper's, often an email, and a transcript gets shared).
//
// NARROW, IT IS "Switched account" ALONE. At 420px "Weekly limit — switched account" clipped to
// "WEEKLY LIMIT — SWITCH…" (measured 2026-12-02), losing the news. Which window it was is what the
// pause card right above the line already says in full.
function LimitAccountSwitchDivider({ window, sourceId, at }: { window: LimitWindow; sourceId?: string; at?: string }) {
  const named = window === "weekly" ? "Weekly" : window === "session" ? "Session" : window === "model" ? "Model" : null
  const why = window === "plan" ? "No active plan" : named ? `${named} usage limit` : "Usage limit"
  const label = `${why} — switched account`
  return (
    <WakeDivider icon={Hourglass} sourceId={sourceId} marker="limit-account-switch" ariaLabel={label} at={at}>
      <span className="min-w-0 truncate">
        <span className={WAKE_DIVIDER_WIDE_ONLY}>{label}</span>
        <span className={WAKE_DIVIDER_NARROW_ONLY}>Switched account</span>
      </span>
    </WakeDivider>
  )
}

// ---- THE BACKGROUND-SHELL HAIRLINE -----------------------------------------------------------------
// Deliberately INDISTINGUISHABLE from the divider the runtime-reported completion draws — same glyph,
// same «guillemets», same outcome words as the server's own `backgroundWakeLabel`. That is the entire
// point: one shell finishing is one event, and which of the two reporters saw it is an accident of
// whether the worker happened to be at rest.
//
// The TASK ID is parsed but not drawn. It is the handle the worker names on an `awaiting` fence, not
// something a reader correlates by eye, and the runtime's own line has never carried one — printing it
// on only the half of the cases frizz reports would put the difference back on the screen.
function ShellDoneDivider({ wake, sourceId, at }: { wake: ShellDoneWake; sourceId?: string; at?: string }) {
  // The server truncates its own label at 64 chars for the same reason: a divider is a hairline, and a
  // 400-character shell description wraps it into a paragraph.
  const desc = wake.label.length > 64 ? `${wake.label.slice(0, 63)}…` : wake.label
  const label = `Background task «${desc}» ${wake.outcome}`
  return (
    <WakeDivider icon={TerminalSquare} sourceId={sourceId} marker="event" ariaLabel={label} at={at}>
      {/* The TITLE is the elastic part, not the sentence. As one truncating span this clipped from the
          right, so a long description cost the line its outcome — "Background task «Running the update
          harness against the bui…" — and the outcome is the news. ChatView's EventLine cuts the
          runtime's own line the same way, which is what keeps the two identical. */}
      <DividerQuotedTitle lead="Background task" title={desc} tail={wake.outcome} />
    </WakeDivider>
  )
}

// ---- THE STATUS HAIRLINE ---------------------------------------------------------------------------
// A PR reaching a terminal state, or CI reaching a terminal verdict. Same watcher, same PR and the same
// class of event as the review divider below, so it wears the same chrome — which it did not until
// 2026-08-18, when it was the last thing a registered watcher said that still arrived as a full-width
// bordered card. Two of them stacked under a run of hairlines is what prompted the fix ("these callouts
// should obviously be hairlines"), and the card was carrying LESS news than the hairlines above it: the
// only thing under its title was one line of state and a parenthetical addressed to the worker.
//
// THE TRAILER IS DROPPED, not rendered. "This watcher is spent" and "STILL ARMED — drop it with
// frizzctl watch-pr" are instructions to the agent about its own registration; a human reading the
// transcript has no watcher to re-register and no command to run.
//
// STATE FIRST, ref second, matching the review divider's `{title} on {ref}` — so the news survives the
// truncation at queue-rail width, where the label clips from the right.
function PrWatchStatusDivider({ wake, sourceId, at }: { wake: PrWatchWake; sourceId?: string; at?: string }) {
  const href = githubRefUrl(wake.ref)
  const ref = href ? (
    <a href={href} target="_blank" rel="noreferrer noopener" className={DIVIDER_LINK}>
      <RefText value={wake.ref} />
    </a>
  ) : (
    <span><RefText value={wake.ref} /></span>
  )
  // ONE CASE TREATMENT ON THE LINE — petite caps end to end, ref included (see the note on the review
  // divider's label). `PR` and `CI` are already uppercase, so they render as full caps and stay legible
  // as the acronyms they are.
  // `gated` is neither of the two verdicts and must not be drawn as one — the ternary that stood here
  // read "passing ? passed : failed", so an approval-gated line would have said CI FAILED.
  const ciLead = wake.kind === "ci"
    ? wake.verdict === "passing" ? "passed" : wake.verdict === "failing" ? "failed" : "awaiting approval"
    : ""
  const lead = wake.kind === "ci" ? `CI ${ciLead}` : `PR ${wake.kind}`
  // The failing jobs — and the held workflows, which are the same thing said about a gate — ride INSIDE
  // the truncating span: naming them is the most useful thing either line can do, and losing the tail of
  // a long list costs nothing the verdict has not already said.
  const jobs = wake.kind !== "ci" ? ""
    : wake.verdict === "failing" && wake.failing.length ? `: ${wake.failing.join(", ")}`
    : wake.verdict === "gated" && wake.gating.length ? `: ${wake.gating.join(", ")}`
    : ""
  // WHICH COMMIT (2026-11-06), as the wake's own line says it: a hairline scrolled back to hours later is
  // the one place a verdict is read long after it stopped being current. Absent on an older line.
  const commit = wake.kind === "ci" && wake.verdict !== "gated" && wake.commit ? ` at ${wake.commit}` : ""
  const checks = wake.kind !== "ci" ? null
    : wake.verdict === "passing" && wake.passed !== undefined
      // The skips ride with the tally rather than replacing it. A green line that hides them is how "15
      // checks green" got said about 3 real successes (nodejs/node#65795, 2026-09-04).
      ? `${wake.passed} ${wake.passed === 1 ? "check" : "checks"} green${wake.skipped ? `, ${wake.skipped} skipped` : ""}`
    : wake.verdict === "gated"
      ? `${wake.gated} ${wake.gated === 1 ? "workflow" : "workflows"} held`
    : null
  return (
    <WakeDivider
      icon={Github}
      sourceId={sourceId}
      marker="github"
      at={at}
      // Only the inert form takes the separator role — a divider carrying a focusable link may not.
      ariaLabel={href ? undefined : `${lead} on ${wake.ref}${commit}${jobs}${checks ? ` · ${checks}` : ""}`}
    >
      <span className="min-w-0 truncate">
        {lead}
        <On />{" "}
        {ref}
        {commit}
        {jobs}
      </span>
      {checks && (
        // Outside the truncating span, like the age on the tail, so a clipped sentence does not take it
        // with it. Dot and tally are two flex items on the label's gap, the same rhythm the age behind
        // them takes (see DividerAge). WIDE ONLY since the rule got its floor: on a narrow row the tally
        // is 110px of the 150 the label has, and what it would push out is the PR the verdict is about.
        <>
          <span aria-hidden="true" className={`shrink-0 opacity-50 ${WAKE_DIVIDER_WIDE_ONLY}`}>·</span>
          <span className={`shrink-0 tabular-nums ${WAKE_DIVIDER_WIDE_ONLY}`}>{checks}</span>
        </>
      )}
    </WakeDivider>
  )
}

// ---- THE PR-STATE HAIRLINE -------------------------------------------------------------------------
// The PR itself moving — a conflict appearing, a label added or dropped, a reviewer requested. Same
// watcher, same chrome and the same one-line shape as the two dividers around it, because it is the
// same class of event: something happened on a PR nobody in this thread was looking at.
//
// The detail is rendered as frizz WROTE it, one opaque string, and it rides INSIDE the truncating span:
// the clauses are ordered by how much they matter (a conflict first, then labels, then a review
// request), so clipping from the right loses the least important one — which is the whole reason
// `prStateChanges` builds them in that order.
function PrWatchStateDivider({ wake, sourceId, at }: { wake: PrWatchStateWake; sourceId?: string; at?: string }) {
  const href = githubRefUrl(wake.ref)
  const ref = href ? (
    <a href={href} target="_blank" rel="noreferrer noopener" className={DIVIDER_LINK}><RefText value={wake.ref} /></a>
  ) : (
    <span><RefText value={wake.ref} /></span>
  )
  return (
    <WakeDivider
      icon={Github}
      sourceId={sourceId}
      marker="github"
      at={at}
      ariaLabel={href ? undefined : `PR updated on ${wake.ref}: ${wake.detail}`}
    >
      <span className="min-w-0 truncate">
        PR updated
        <On />{" "}
        {ref}
        {`: ${wake.detail}`}
      </span>
    </WakeDivider>
  )
}

// ---- THE REVIEW-ACTIVITY HAIRLINE ------------------------------------------------------------------
function GithubSteerDivider({ steer, text, sourceId, at }: { steer: GithubWakeSteer; text: string; sourceId?: string; at?: string }) {
  const refUrl = githubRefUrl(steer.ref)
  const total = steer.items.length + steer.omitted
  // THE FIRST-PARK REPLAY IS NOT NEWS, and saying "2 new items" about a PR's existing history is a lie
  // the reader acts on. It reads as what it is — the watcher catching the worker up — and it never
  // names an actor or an age, because "who filed it" and "how stale" are questions about an EVENT.
  const backlog = isGithubWakeBacklog(text)
  // A wake carrying exactly ONE item is the common case by far, and it is said entirely by the divider's
  // label: the kind, who filed it, which PR, and how stale. Several items read as a count — naming three
  // kinds in one line is worse than counting them, and the worker has the full list either way.
  const only = !backlog && steer.items.length === 1 && steer.omitted === 0 ? steer.items[0] : null
  // ONE link on the line, and it is the ref. The card this replaced put a link on the title AND on the
  // ref AND a glyph beside them — three marks that all looked interactive, with no hierarchy saying
  // which one to press.
  //
  // So the two collapse into one: the visible text stays `owner/repo#N`, but for a single item the href
  // is that ITEM'S PERMALINK. "Read that exact comment" is the whole point of the wake, and a comment
  // permalink IS a url on that PR — following the ref lands you on the PR *at the comment*, which is
  // strictly what you wanted from either of the two links. A burst has no single item to deep-link, so
  // it points at the PR and its rows carry their own permalinks.
  const href = safeGithubWakeUrl(only?.url, steer.ref) ?? refUrl
  // "ALREADY on", not "caught up ON … ON": the ref is appended with `on` below, so any title ending in a
  // preposition says it twice. `already` is also the word doing the work — it is what tells the reader
  // this is history the watcher handed over, not something that just happened.
  const title = backlog
    ? `${total} ${total === 1 ? "item" : "items"} already`
    : wakeCardTitle(total, steer.items[0]?.label ?? "item", only?.actor)
  // WHO FILED IT is the first thing a narrow row gives up (WAKE_DIVIDER_WIDE_ONLY): the kind and the PR
  // are what say whether to open it, and the author is one click behind the ref. `New` goes with it —
  // a wake is news by definition — which leaves `Review comment #587`, the kind and the PR.
  const from = !backlog && only?.actor && title.endsWith(` from @${only.actor}`) ? ` from @${only.actor}` : ""
  const fresh = !backlog && title.startsWith("New ") ? "New " : ""
  // ONE CASE TREATMENT ON THE LINE, and that is the whole fix.
  //
  // The label used to escape three of its own runs back to ordinary case with `WAKE_DIVIDER_IDENT` — the
  // login, the ref and the age — on the reasoning that a GitHub token is something you match by eye and
  // small capitals make it read as prose. Each escape was defensible alone; together they alternated the
  // line's casing FOUR times in twelve words, and the line stopped reading as a line.
  //
  // So it wears its family's treatment whole, like every other divider in the transcript (the shell
  // wake, the sub-agent wake, the collapsed-run summary — all petite-caps end to end). The ref keeps its
  // link underline, which is what marks it as the thing to press; it no longer needs a second signal in
  // a different alphabet. `WAKE_DIVIDER_IDENT` survives for callers with a genuinely mixed line.
  const ref = href ? (
    <a href={href} target="_blank" rel="noreferrer noopener" className={DIVIDER_LINK}>
      <RefText value={steer.ref} />
    </a>
  ) : (
    <span><RefText value={steer.ref} /></span>
  )
  return (
    <WakeDivider
      icon={Github}
      sourceId={sourceId}
      marker="github"
      // A single item dates by GITHUB's clock — when the comment was filed is the news, and how stale it
      // is answers whether to hurry. A burst or a backlog has no one instant to name, so it dates by the
      // delivery like every other wake; a backlog above all must not carry an item's age, because "how
      // stale" is a question about an event and a first-park replay is not one.
      at={only?.at ?? at}
      // Only the inert form takes the separator role — a divider carrying a focusable link may not.
      // The sentence here must stay in step with the nodes below.
      ariaLabel={href ? undefined : `${title} on ${steer.ref}`}
    >
      {/* The label TRUNCATES rather than wrapping. At queue-rail width the full sentence does not fit,
          and a divider whose label wraps to four lines stops being a hairline at all — it was the first
          thing that broke when this shape was tried. */}
      <DividerSentenceOnRef
        sentence={
          <>
            {fresh && <span className={WAKE_DIVIDER_WIDE_ONLY}>{fresh}</span>}
            {title.slice(fresh.length, title.length - from.length)}
            {from && <span className={WAKE_DIVIDER_WIDE_ONLY}>{from}</span>}
          </>
        }
      >
        {ref}
      </DividerSentenceOnRef>
    </WakeDivider>
  )
}
