/**
 * When a host's change counts as done.
 *
 * A success status only says that something answered. The reply itself has to
 * say ok, and carry what was asked for: this event, this person, this state.
 */
import type { ApiResult } from '../services/events.ts';
import { errorCopy, UNCONFIRMED_CHANGE } from './errorCopy.ts';

/** True when the reply says ok and every expected field is in it with that value. */
export function confirmsChange<T extends { ok: boolean }>(res: ApiResult<T>, expected: Partial<Omit<T, 'ok'>>): boolean {
  const reply = res.ok ? (res.data as Record<string, unknown> | undefined) : undefined;
  return reply?.ok === true && Object.entries(expected).every(([field, value]) => reply[field] === value);
}

/** What to say of a change that was not confirmed. It is UNCONFIRMED_CHANGE unless the server refused in its own words. */
export function changeFailure(res: ApiResult<unknown>, failure: string): string {
  return res.ok ? UNCONFIRMED_CHANGE : errorCopy(res.message, failure, UNCONFIRMED_CHANGE);
}
