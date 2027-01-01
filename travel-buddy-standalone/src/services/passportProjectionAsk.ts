/**
 * When a question about a Passport that got no answer may be put again.
 *
 * A read that failed takes the Passport's preview away (hooks/usePassportProjection), and that stays so: an answer that
 * says no, one that the server could not give (its account gate refuses with 503) and one that cannot be read do it at
 * once. A lost connection is no answer at all. Until now it counted as failed in the same instant, while a slow
 * connection had ten seconds, and what was shown stayed for as long. So the question is put again within those ten
 * seconds. Nothing is ever shown for longer than one question that waits.
 */
import { signInMissing } from './signInMissing.ts';

/** Why the server says no: one of the two blocked the other, it is not open to this person, it is not there (any more), or this login may not ask. */
export type PassportNo = 'blocked' | 'private' | 'gone' | 'login';

/** The no in a status. A server that is broken, busy or cannot check says no to nobody. */
export function noInStatus(status: number): PassportNo | null {
  return status === 404 || status === 410 ? 'gone' : status === 401 || status === 403 ? 'login' : null;
}

/** The no in a card that the server closed. A reason that this version does not know is taken as the strictest one. */
export function noInCard(restricted: unknown): PassportNo {
  const reason = (restricted as { reason?: unknown } | null)?.reason;
  return reason === 'private' ? 'private' : reason === 'account_unavailable' ? 'gone' : 'blocked';
}

/**
 * Whether a page that stands open on somebody has to be read again from the beginning, because the server said no.
 *
 * What the page got from the Passport's public address was allowed at that time, and it carries a name, a photo and
 * postcards. A no that came later is newer than all of it. So nothing of it stays, and the server is asked what may be
 * shown now. If it then gives the public page and still says the same no to the rest, that is its newest word on both:
 * the page stays, and is not read in circles. Another no is a new one, and so is one after the Passport was read.
 *
 * Without having been read, only a block and an account that is gone count at once: the public address asks for these two
 * in the same way, so it must have changed. "Private" and "login" can stand beside a public page for good (somebody
 * whose Passport is for friends while their profile is public), and such a page would be drawn twice at every visit.
 */
export function readsPageAgain(said: { no: PassportNo | null; /** The no after which the page was read last, if it was. */ answered: PassportNo | null; /** The Passport was read since then. */ readSince: boolean }): boolean {
  if (!said.no) return false;
  return said.readSince || said.no !== said.answered && (said.no === 'blocked' || said.no === 'gone');
}

/** The time one question has, the same as in fetchOwnedApi. */
export const ASK_LIMIT_MS = 10_000;
const PAUSES_MS = [1_500, 3_000, 4_000];
/** With less than this left, no answer would arrive in time. */
const NEEDED_MS = 1_000;

/** What is left of the ten seconds. A clock that was moved leaves nothing. */
export function timeLeft(askedAt: number, now: number): number {
  const left = askedAt + ASK_LIMIT_MS - now;
  return left > 0 && left <= ASK_LIMIT_MS ? left : 0;
}

/** How long to wait before the next try, or null when the read has failed. `tries` counts those that were made. */
export function askAgainAfter(askedAt: number, now: number, tries: number): number | null {
  const pause = PAUSES_MS[tries - 1];
  return pause !== undefined && timeLeft(askedAt, now) - pause >= NEEDED_MS ? pause : null;
}

/** Whether what a request threw means that no answer came: no connection, no time, or no token while the login stays. */
export function nobodyAnswered(error: unknown): boolean {
  return error instanceof TypeError || signInMissing(error) || (error instanceof Error && error.message.startsWith('Request timed out'));
}
