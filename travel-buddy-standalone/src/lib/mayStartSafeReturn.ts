/**
 * Whether a page may offer a new Safe Return: only when it is known that none is running. A timer that is still being
 * read, or that could not be read, may be running and may alert people, so nothing new is offered beside it.
 * Whether Safe Return is switched on at all is not asked here.
 */
export function mayStartSafeReturn(timer: { session: unknown; failed: boolean; reading: boolean }): boolean {
  return !timer.session && !timer.failed && !timer.reading;
}
