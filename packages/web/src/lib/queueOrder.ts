import { ArrowDownNarrowWide, ArrowDownWideNarrow, type LucideIcon } from "lucide-react"
import type { QueueDirection } from "../groups.ts"

/** The queue's two orders as the sidebar's chip (RailViewChips) and the phone's Queue head (MobileBoard
 *  QueueOrderButton) both name them: one word and one glyph for each, in the order the chip's menu lists them. */
export const QUEUE_ORDERS: Record<QueueDirection, { label: string; Icon: LucideIcon }> = {
  fifo: { label: "Oldest first", Icon: ArrowDownNarrowWide },
  lifo: { label: "Newest first", Icon: ArrowDownWideNarrow },
}

/** The order that is not on: what a one-tap switch goes to. */
export const otherQueueOrder = (order: QueueDirection): QueueDirection => (order === "fifo" ? "lifo" : "fifo")
