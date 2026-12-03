import { useEffect } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useSnapshot } from "valtio"
import type { DiskUsage, MachineStatus } from "@frizz/shared"
import { rpc } from "./rpc.ts"
import { store } from "../store.ts"
import { DISK_POLL_MS, fillRate, keepReadings } from "../lib/machineReadings.ts"

// The disk readings the trend is measured over, shared by every reader of the query (the phone's Connected
// row and the computer page behind it read one trend, not one each). The last minute's only, and real
// readings whatever opened them, so Settings closed and opened again a moment later keeps its trend.
let kept: DiskUsage[] = []

/**
 * THE FRIZZ MACHINE, READ ONLY WHILE SOMETHING SHOWS IT (2026-12-04). Every 3s while a row that reads it is
 * mounted, which is only while Settings is open; nothing reads it otherwise.
 *
 * The reading comes from the same machine over the same connection, so the two go down together (an update's
 * restart, a dropped network). It is asked only while connected, and a failed ask hides it: the query keeps
 * its last answer through every failure, and a row would show a stale reading as if it were live. A drop also
 * clears the answer, so on reconnecting the rows wait for a reading from this connection rather than showing
 * the one from before it (after a reboot, the old uptime beside a fresh connection).
 */
export function useMachineStatus(): { status?: MachineStatus; rate?: number; connected: boolean; failed: boolean } {
  const { connection } = useSnapshot(store)
  const connected = connection === "open"
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ["machineStatus"],
    queryFn: async ({ signal }) => {
      const status = await rpc.machineStatus(undefined, { signal })
      kept = keepReadings(kept, status.disk)
      return status
    },
    refetchInterval: DISK_POLL_MS,
    staleTime: 0,
    gcTime: 0,
    enabled: connected,
  })
  // A gap is not a minute of no change: the trend starts again once it reads again.
  useEffect(() => {
    if (!connected || query.isError) kept = []
    // The query itself, not resetQueries: that refetches a query any observer still holds enabled, and on the
    // computer page the first row's effect runs before the other two rows have disabled theirs. reset() cancels
    // what is in flight and clears the answer, and asks nothing.
    if (!connected) client.getQueryCache().find({ queryKey: ["machineStatus"], exact: true })?.reset()
  }, [connected, query.isError, client])
  const status = connected && !query.isError ? query.data : undefined
  return { status, rate: status ? fillRate(kept) : undefined, connected, failed: connected && query.isError }
}
