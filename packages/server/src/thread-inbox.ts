import { RpcRefusal } from "@frizz/rpc/server"
import type { OwnInboxInput, OwnInboxResult } from "@frizz/shared"
import type { SessionRow, Storage } from "./storage.ts"
import acceptInboxMessageQuery from "../queries/thread_inbox/accept_inbox_message.sql"
import dropRefusedInboxMessageQuery from "../queries/thread_inbox/drop_refused_inbox_message.sql"
import getInboxMessageQuery from "../queries/thread_inbox/get_inbox_message.sql"
import hasInboxMessagesQuery from "../queries/thread_inbox/has_inbox_messages.sql"
import listInboxQuery from "../queries/thread_inbox/list_inbox.sql"
import markInboxMessageQuery from "../queries/thread_inbox/mark_inbox_message.sql"
import recordInboxMessageQuery from "../queries/thread_inbox/record_inbox_message.sql"

type Recipient = Pick<SessionRow, "slug" | "session_id">
type Item = OwnInboxResult["items"][number]
const pageSize = 20

// The ledger cedes the message to the provider's transcript, whose records can be delayed,
// combined or rewritten. Keep just the peer input, including its permission guidance. Write
// before crossing the transport: the worker may use the id before the receipt gets back.
// A replay of the same transport id never unarchives it. Equal words in two sends are NOT a replay.
export function recordInboxMessage(storage: Storage, row: Recipient, entry: Omit<Item, "mark" | "acceptedAt"> & { message: string }): void {
  storage.scope.run(recordInboxMessageQuery, { slug: row.slug, session: row.session_id, ...entry })
}

// Acceptance can mean queued, not reviewed. A server lost mid-send leaves an unconfirmed
// message, never an instruction to resend. A refusal cannot retract a worker's own mark.
export function finishInboxDelivery(storage: Storage, row: Recipient, id: string, accepted: boolean): void {
  const key = { slug: row.slug, session: row.session_id, id }
  if (accepted) {
    storage.scope.run(acceptInboxMessageQuery, { ...key, now: Date.now() })
  } else {
    storage.scope.run(dropRefusedInboxMessageQuery, key)
  }
}

export function hasInboxMessages(storage: Storage, row: Recipient): boolean {
  return storage.scope.run(hasInboxMessagesQuery, { slug: row.slug, session: row.session_id }) !== null
}

export function ownInbox(storage: Storage, input: OwnInboxInput): OwnInboxResult {
  const row = storage.getSession(input.slug)
  if (!row) throw new RpcRefusal("This thread is not registered here")
  const scope = storage.scope
  const key = { slug: row.slug, session: row.session_id }
  if (!input.id) {
    if (input.mark) throw new RpcRefusal("Name the inbox message to mark")
    // Page by sequence, not an offset: archiving a row or receiving another between pages
    // must neither skip an older message nor show one twice. Never load bodies for a list.
    const rows = scope.run(listInboxQuery, {
      ...key, before: input.before ?? Number.MAX_SAFE_INTEGER, all: input.all ? 1 : 0, limit: pageSize + 1,
    }) as (Item & { seq: number })[]
    const items = rows.slice(0, pageSize).map(({ seq, ...item }) => item)
    return rows.length > pageSize ? { items, next: rows[pageSize - 1].seq } : { items }
  }
  if (input.all || input.before !== undefined) throw new RpcRefusal("--all and --before are for listing messages, not one id")
  const target = { ...key, id: input.id }
  if (input.mark) {
    scope.run(markInboxMessageQuery, { ...target, mark: input.mark })
  }
  const found = scope.run(getInboxMessageQuery, target) as (Item & { message: string }) | null
  if (!found) throw new RpcRefusal("No such message in this thread's inbox")
  const { message, ...item } = found
  if (input.mark && item.mark !== input.mark) throw new RpcRefusal(`Already marked ${item.mark}`)
  return input.mark ? { items: [item] } : { items: [item], message }
}
