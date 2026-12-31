/**
 * Where Live Plans puts a request whose answer was lost. One that was open before this visit stands above the search:
 * whoever comes back for it finds it at once. One that is made now stays where it happened, beside the results or beside
 * the publishing form. The place is decided once, when the page has read what is open, and nothing moves after that.
 */
export type OpenRequestPlace = 'above' | 'search' | 'publish';

/** After this long somebody reads the page, even if nobody has touched it. */
export const OPENING_MS = 2000;

/** For so long after the list of withdrawals has come in, its buttons do nothing: a finger may still be on its way to what stood there. */
export const ARRIVING_MS = 600;

/** Something may still be put above the search: nobody has touched, scrolled or filled in anything yet. */
export function stillOpening(touched: boolean, openMs: number): boolean {
  return !touched && openMs < OPENING_MS;
}

export const outingKey = (outing: string) => `outing/${outing}`;
export const submissionKey = (sent: { kind: string; parent: string }) => `${sent.kind}/${sent.parent}`;

/**
 * What stands above the search. `last` is what stood there, or null before the first reading. One that has its answer is
 * not open any more and goes, so a later one about the same outing is not taken for it.
 */
export function fromBefore(last: readonly string[] | null, open: readonly string[], opening: boolean): string[] {
  if (last) return last.filter((key) => open.includes(key));
  return opening ? [...open] : [];
}

/**
 * What stands on the page after another reading. While one is being checked (`held`) the device's list leaves it out, as
 * if it had its answer. It stays, and in its place: whoever pressed the check still waits there. New ones come last.
 */
export function stillStanding<T>(last: readonly T[], now: readonly T[], held: ReadonlySet<string>, key: (one: T) => string): T[] {
  const found = new Map(now.map((one) => [key(one), one] as const)), shown = new Set(last.map(key));
  return [
    ...last.flatMap((one) => found.get(key(one)) ?? (held.has(key(one)) ? [one] : [])),
    ...now.filter((one) => !shown.has(key(one))),
  ];
}

/** `beside`: what belongs to something that stands above the search, such as a withdrawal that was made there. */
export function openRequestPlace(key: string, before: readonly string[] | null, beside: readonly string[] = []): OpenRequestPlace {
  if (before?.includes(key) || beside.includes(key)) return 'above';
  return key.startsWith('publish/') ? 'publish' : 'search';
}

/**
 * The list of what can be withdrawn is read from the server, later than the rest. It stands above the search when it
 * holds something, or when it could not be read (null), as long as the page is still opening.
 */
export function withdrawalsAbove(items: readonly unknown[] | null, opening: boolean): boolean {
  return opening && (!items || items.length > 0);
}
