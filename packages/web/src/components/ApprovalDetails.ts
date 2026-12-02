import { createElement, Fragment } from "react"
import type {
  InteractionCapability,
  InteractionCommandAction,
  InteractionFileChangeDisplay,
  InteractionPayload,
} from "@frizz/shared"

type ApprovalPayload = Extract<InteractionPayload, {
  kind: "command-approval" | "file-approval" | "permission-approval"
}>

const h = createElement

// `large` is the phone's reading size (lib/phoneApprovals): the card there is read, and answered from the
// bottom bar, so what has to be read to decide (the label, the command, the path) steps up to the phone's
// prose sizes. Footnotes keep theirs.
export function ApprovalDetails({ payload, large = false }: { payload: ApprovalPayload; large?: boolean }) {
  const label = large ? "text-[13px]" : "text-[12px]"
  if (payload.kind === "command-approval") {
    return h(Fragment, null,
      h("div", { className: `${label} text-muted` }, "Command"),
      h("div", { className: `mt-0.5 break-words font-medium text-fg ${large ? "text-[15px]" : "text-[13px]"}` }, payload.command.summary),
      payload.command.workingDirectoryLabel
        ? h("div", { className: "mt-1 break-all text-[10.5px] text-muted-70" }, "Working directory: ", payload.command.workingDirectoryLabel)
        : null,
      h(PreviewDisclosure, { label: "Redacted command preview", text: payload.command.preview, large }),
      payload.command.actions ? h(CommandActionList, { actions: payload.command.actions }) : null,
      payload.capabilities ? h(CapabilityList, { capabilities: payload.capabilities }) : null,
    )
  }
  if (payload.kind === "file-approval") {
    return h(Fragment, null,
      h("div", { className: `${label} text-muted` }, fileOperationLabel(payload.operation)),
      h("div", { className: `mt-0.5 break-all font-mono-keep text-fg ${large ? "text-[13.5px]" : "text-[12px]"}` }, payload.pathLabel),
      payload.destinationLabel
        ? h("div", { className: `mt-1 break-all font-mono-keep text-muted ${large ? "text-[12.5px]" : "text-[11px]"}` }, "→ ", payload.destinationLabel)
        : null,
      payload.grantRootLabel
        ? h("section", { "aria-label": "Requested session write root", className: "mt-2.5 min-w-0 rounded-md border border-attention/35 bg-attention-fill/[0.06] px-2.5 py-2" },
            h("h4", { className: "text-[10px] font-medium uppercase tracking-[0.07em] text-attention-soft-80" }, "Requested session write root"),
            h("div", { className: "mt-1 min-w-0 break-all font-mono-keep text-[10.5px] text-fg/85" }, payload.grantRootLabel),
            payload.scopeLabel
              ? h("div", { className: "mt-1.5 whitespace-pre-wrap break-words text-[10.5px] leading-snug text-attention-soft-75" }, payload.scopeLabel)
              : null,
          )
        : null,
      payload.diffPreview ? h(PreviewDisclosure, { label: "Plain-text diff preview", text: payload.diffPreview, large }) : null,
      payload.changes ? h(FileChangeList, { changes: payload.changes }) : null,
    )
  }
  // Only what the operator has to read to decide: the exact text being authorized, then where it runs.
  // The permission id and the tool name are already the card's title, so neither is repeated here.
  // A `promptLabel` means the preview is a shell line, so the directory renders as its prompt — real
  // spaces around the caret, not padding, so selecting the block copies a line you could paste.
  return h(Fragment, null,
    payload.preview
      ? h("pre", {
          className: `max-h-64 max-w-full min-w-0 overflow-auto rounded-md border border-border/70 bg-bg/40 whitespace-pre-wrap break-words font-mono-keep leading-relaxed text-fg/90 ${large ? "px-3 py-2.5 text-[13px]" : "px-2.5 py-2 text-[11.5px]"}`,
        },
        payload.promptLabel ? h("span", { className: "text-shell/90" }, payload.promptLabel) : null,
        payload.promptLabel ? h("span", { className: "text-accent" }, " ❯ ") : null,
        payload.preview)
      : null,
    payload.resourceLabel
      ? h("div", { className: `mt-1 break-all text-muted ${large ? "text-[12.5px]" : "text-[11px]"}` }, "Resource: ", payload.resourceLabel)
      : null,
    payload.workingDirectoryLabel
      ? h("div", { className: "mt-1.5 break-all text-[10.5px] text-muted-70" }, "Working directory: ", payload.workingDirectoryLabel)
      : null,
    payload.scopeLabel
      ? h("div", { className: `mt-2 whitespace-pre-wrap break-words leading-snug text-muted ${large ? "text-[12.5px]" : "text-[11px]"}` }, payload.scopeLabel)
      : null,
    payload.capabilities ? h(CapabilityList, { capabilities: payload.capabilities }) : null,
  )
}

function PreviewDisclosure({ label, text, large = false }: { label: string; text: string; large?: boolean }) {
  return h("details", {
    className: "mt-2.5 min-w-0 rounded-md border border-border/70 bg-bg/35",
    open: text.length < 1_200,
  },
  h("summary", {
    className: `cursor-pointer px-2.5 text-muted outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ink-50 ${large ? "py-2.5 text-[12.5px]" : "py-2 text-[10.5px]"}`,
  }, label),
  h("pre", {
    className: `max-h-64 max-w-full min-w-0 overflow-auto border-t border-border/60 px-2.5 py-2 whitespace-pre-wrap break-words font-mono-keep leading-relaxed text-fg/80 ${large ? "text-[12.5px]" : "text-[11px]"}`,
  }, text))
}

function CommandActionList({ actions }: { actions: readonly InteractionCommandAction[] }) {
  return h("section", { "aria-label": "Parsed command actions", className: "mt-3 min-w-0" },
    h("h4", { className: "text-[10px] font-medium uppercase tracking-[0.07em] text-muted-75" }, "Parsed actions"),
    h("ul", { className: "mt-1.5 flex min-w-0 flex-col gap-2" }, actions.map((action, index) =>
      h("li", { key: index, className: "min-w-0 rounded-md border border-border/65 bg-bg/25 px-2.5 py-2" },
        h("div", { className: "text-[11px] font-medium text-fg/90" }, commandActionLabel(action.kind)),
        action.resourceLabel
          ? h("div", { className: "mt-0.5 break-all font-mono-keep text-[10.5px] text-muted" }, action.resourceLabel)
          : null,
        action.queryLabel
          ? h("div", { className: "mt-0.5 break-all text-[10.5px] text-muted" }, "Query: ", action.queryLabel)
          : null,
        h(PreviewDisclosure, { label: `${commandActionLabel(action.kind)} command detail`, text: action.commandPreview }),
      )),
    ),
  )
}

function FileChangeList({ changes }: { changes: readonly InteractionFileChangeDisplay[] }) {
  return h("section", { "aria-label": "Affected file changes", className: "mt-3 min-w-0" },
    h("h4", { className: "text-[10px] font-medium uppercase tracking-[0.07em] text-muted-75" }, "Affected changes"),
    h("ol", { className: "mt-1.5 flex min-w-0 flex-col gap-2" }, changes.map((change, index) =>
      h("li", { key: index, className: "min-w-0 rounded-md border border-border/65 bg-bg/25 px-2.5 py-2" },
        h("div", { className: "text-[11px] font-medium text-fg/90" }, fileOperationLabel(change.operation)),
        h("div", { className: "mt-0.5 break-all font-mono-keep text-[10.5px] text-fg/80" }, change.pathLabel),
        change.destinationLabel
          ? h("div", { className: "mt-0.5 min-w-0 break-all font-mono-keep text-[10.5px] text-muted" }, "→ ", change.destinationLabel)
          : null,
        change.diffPreview
          ? h(PreviewDisclosure, { label: `${fileOperationLabel(change.operation)} plain-text diff`, text: change.diffPreview })
          : null,
      )),
    ),
  )
}

function CapabilityList({ capabilities }: { capabilities: readonly InteractionCapability[] }) {
  return h("section", { "aria-label": "Requested capabilities", className: "mt-3 min-w-0" },
    h("h4", { className: "text-[10px] font-medium uppercase tracking-[0.07em] text-muted-75" }, "Requested capabilities"),
    h("ul", { className: "mt-1.5 flex min-w-0 flex-col gap-2" }, capabilities.map((capability, index) =>
      h("li", { key: index, className: "min-w-0 rounded-md border border-border/65 bg-bg/25 px-2.5 py-2" },
        h(CapabilityDetail, { capability }),
      )),
    ),
  )
}

function CapabilityDetail({ capability }: { capability: InteractionCapability }) {
  if (capability.kind === "network") {
    const state = capability.enabled === true
      ? "Enable network access"
      : capability.enabled === false
        ? "Disable network access"
        : "Network access request"
    return h(Fragment, null,
      h("div", { className: "text-[11px] font-medium text-fg/90" }, state),
      capability.hosts.length > 0 ? h(PlainResourceList, { label: "Hosts and protocols", values: capability.hosts }) : null,
    )
  }
  if (capability.kind === "filesystem") {
    const access = capability.access === "read"
      ? "Read filesystem paths"
      : capability.access === "write"
        ? "Write filesystem paths"
        : "Deny filesystem paths"
    return h(Fragment, null,
      h("div", { className: "text-[11px] font-medium text-fg/90" }, access),
      h(PlainResourceList, { label: "Paths", values: capability.resources }),
    )
  }
  if (capability.kind === "glob-scan") {
    return h(Fragment, null,
      h("div", { className: "text-[11px] font-medium text-fg/90" }, "Filesystem glob scanning"),
      h("div", { className: "mt-0.5 text-[10.5px] text-muted" }, "Maximum depth: ", String(capability.depth)),
    )
  }
  if (capability.kind === "exec-policy") {
    return h(Fragment, null,
      h("div", { className: "text-[11px] font-medium text-fg/90" }, "Future command policy amendment"),
      h(PlainResourceList, { label: "Command prefix tokens", values: capability.prefixes }),
    )
  }
  return h(Fragment, null,
    h("div", { className: "text-[11px] font-medium text-fg/90" }, capability.access === "allow" ? "Allow future network hosts" : "Deny future network hosts"),
    h(PlainResourceList, { label: "Hosts", values: capability.hosts }),
  )
}

function PlainResourceList({ label, values }: { label: string; values: readonly string[] }) {
  return h("div", { className: "mt-1 min-w-0" },
    h("div", { className: "sr-only" }, label),
    h("ul", { "aria-label": label, className: "flex min-w-0 flex-col gap-0.5" }, values.map((value, index) =>
      h("li", { key: index, className: "min-w-0 break-all font-mono-keep text-[10.5px] text-muted" }, value),
    )),
  )
}

function commandActionLabel(kind: InteractionCommandAction["kind"]): string {
  switch (kind) {
    case "read": return "Read a file"
    case "list-files": return "List files"
    case "search": return "Search files"
    case "unknown": return "Unclassified command"
  }
}

export function fileOperationLabel(
  operation: Extract<InteractionPayload, { kind: "file-approval" }>["operation"] | InteractionFileChangeDisplay["operation"],
): string {
  switch (operation) {
    case "read": return "Read file"
    case "create": return "Create file"
    case "write": return "Modify file"
    case "move": return "Move file"
    case "delete": return "Delete file"
    case "execute": return "Execute file"
    case "other": return "File operation"
  }
}

export type { ApprovalPayload }
