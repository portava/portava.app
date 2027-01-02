/**
 * Whether a recap that was read stays on the page when something beside it, like the person's own photos, could not be
 * read. It stays while only an answer is missing. It goes when the server says that this is not open to them (signed
 * out, banned, blocked, switched off), or when another account may be using the app by now.
 */
export function keepsRecap(error: unknown, sameAccount: boolean): boolean {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return sameAccount && status !== 401 && status !== 403 && status !== 404;
}

/** What is said when it goes. */
export const recapGone = (error: unknown): string => (error as { status?: unknown } | null | undefined)?.status === 401
  ? 'Sign in again to see this recap.' : 'This recap is not open to you right now. Open it again to see how it stands.';

/** Two photos of one post have the same title, so each is counted among those of its kind: " 2 of 3". Nothing for the only one. */
export function countedAs(kinds: readonly string[], at: number): string {
  const same = (upTo: number) => kinds.slice(0, upTo).filter((kind) => kind === kinds[at]).length;
  return same(kinds.length) > 1 ? ` ${same(at + 1)} of ${same(kinds.length)}` : '';
}
