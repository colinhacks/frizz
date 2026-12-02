/** Every thread of `project`'s board on the server at `origin`, slug → number (absent: no number). */
export function threadNumbers(origin: string | URL, project: string): Promise<Record<string, number | undefined>>

/** Does an address token (a `?thread=` value, a `/thread/<token>` segment) name this thread? */
export function addressNames(token: string | null | undefined, slug: string, number: number | undefined): boolean
