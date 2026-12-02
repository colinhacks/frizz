/** Every thread of `project`'s board, slug → number; waits (up to 15s) until each slug in `wait` has one. */
export function threadNumbers(origin: string | URL, project: string, wait?: readonly string[]): Promise<Record<string, number | undefined>>

/** Does an address token (a `?thread=` value, a `/thread/<token>` segment) name this thread? */
export function addressNames(token: string | null | undefined, slug: string, number: number | undefined): boolean

/** `path` (or a whole URL) with the thread it names written as `slug`, when it names that thread by number. */
export function withThreadSlug(path: string, slug: string, number: number | undefined): string
