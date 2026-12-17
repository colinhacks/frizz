import { RpcRefusal } from "@frizz/rpc/server"
import type { OwnInboxInput, OwnInboxResult } from "@frizz/shared"
import type { SessionRow, Storage } from "./storage.ts"

type Recipient = Pick<SessionRow, "slug" | "session_id">
type Item = OwnInboxResult["items"][number]
const own = "project_id = @project_id AND thread_slug = @slug AND session_id = @session"
const fields = "delivery_id AS id, sender, received_at AS receivedAt, accepted_at AS acceptedAt, preview, mark"
const pageSize = 20

// The ledger cedes the message to the provider's transcript, whose records can be delayed,
// combined or rewritten. Keep just the peer input, including its permission guidance. Write
// before crossing the transport: the worker may use the id before the receipt gets back.
// A replay of the same transport id never unarchives it. Equal words in two sends are NOT a replay.
export function recordInboxMessage(storage: Storage, row: Recipient, entry: Omit<Item, "mark" | "acceptedAt"> & { message: string }): void {
  storage.scope.prepare(`
    INSERT INTO thread_inbox (project_id, thread_slug, session_id, seq, delivery_id, sender, received_at, preview, message)
    VALUES (@project_id, @slug, @session, (SELECT COALESCE(MAX(seq), 0) + 1 FROM thread_inbox WHERE ${own}),
            @id, @sender, @receivedAt, @preview, @message)
    ON CONFLICT(project_id, thread_slug, session_id, delivery_id) DO NOTHING
  `).run({ slug: row.slug, session: row.session_id, ...entry })
}

// Acceptance can mean queued, not reviewed. A server lost mid-send leaves an unconfirmed
// message, never an instruction to resend. A refusal cannot retract a worker's own mark.
export function finishInboxDelivery(storage: Storage, row: Recipient, id: string, accepted: boolean): void {
  const where = `${own} AND delivery_id = @id AND accepted_at IS NULL`
  const key = { slug: row.slug, session: row.session_id, id }
  if (accepted) {
    storage.scope.prepare(`UPDATE thread_inbox SET accepted_at = @now WHERE ${where}`).run({ ...key, now: Date.now() })
  } else {
    storage.scope.prepare(`DELETE FROM thread_inbox WHERE ${where} AND mark IS NULL`).run(key)
  }
}

export function hasInboxMessages(storage: Storage, row: Recipient): boolean {
  return !!storage.scope.prepare(`SELECT 1 FROM thread_inbox WHERE ${own} AND mark IS NULL LIMIT 1`)
    .get({ slug: row.slug, session: row.session_id })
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
    const rows = scope.prepare<object, Item & { seq: number }>(`
      SELECT seq, ${fields} FROM thread_inbox WHERE ${own} AND seq < @before
      ${input.all ? "" : "AND mark IS NULL"} ORDER BY seq DESC LIMIT ${pageSize + 1}
    `).all({ ...key, before: input.before ?? Number.MAX_SAFE_INTEGER })
    const items = rows.slice(0, pageSize).map(({ seq, ...item }) => item)
    return rows.length > pageSize ? { items, next: rows[pageSize - 1].seq } : { items }
  }
  if (input.all || input.before !== undefined) throw new RpcRefusal("--all and --before are for listing messages, not one id")
  const where = `${own} AND delivery_id = @id`
  const target = { ...key, id: input.id }
  if (input.mark) {
    scope.prepare(`UPDATE thread_inbox SET mark = @mark WHERE ${where} AND mark IS NULL`)
      .run({ ...target, mark: input.mark })
  }
  const found = scope.prepare<object, Item & { message?: string }>(
    `SELECT ${fields}${input.mark ? "" : ", message"} FROM thread_inbox WHERE ${where}`,
  ).get(target)
  if (!found) throw new RpcRefusal("No such message in this thread's inbox")
  const { message, ...item } = found
  if (input.mark && item.mark !== input.mark) throw new RpcRefusal(`Already marked ${item.mark}`)
  return message === undefined ? { items: [item] } : { items: [item], message }
}
