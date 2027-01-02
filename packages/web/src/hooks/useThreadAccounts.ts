import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { rpcFor } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { scopedKey } from "../lib/projectScope.tsx"
import { newThreadAccounts, type AccountPick, type ProfileGridAccounts } from "../lib/threadAccounts.ts"

/** The accounts a new Claude thread may start on, for the control in the model menu's Claude heading
 *  (lib/threadAccounts.ts). Read when the prompt box mounts, so the control is there on the menu's first frame, and
 *  again each time the menu opens (useDispatchProfile recheckMenu). Off, the server answers without running the helper. */
export function useThreadAccounts(
  project: string | undefined,
  picked: AccountPick | undefined,
  onPick: (account: AccountPick | undefined) => void,
): ProfileGridAccounts | undefined {
  const readAndAnswerHost = useReadAndAnswerHost()
  const answer = useQuery({
    queryKey: scopedKey(["threadAccounts"], project),
    queryFn: () => rpcFor(project).threadAccounts(),
    enabled: !readAndAnswerHost,
    retry: false,
    staleTime: 60_000,
  })
  const list = answer.data?.list
  return useMemo(() => newThreadAccounts(list, picked, onPick), [list, picked, onPick])
}
