/**
 * Whether a timer belongs to a layover, whose rules differ: it ends when the person must be back at the airport, so
 * it cannot be extended, and while the layover runs only the arrival there closes it. Once the layover is over no
 * arrival is taken any more, and "I'm Safe" closes it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { getActiveLayoverSession, getLayoverSafeReturnProduct, reportLayoverCheckpoint } from '../../services/layover.ts';
import { cancelReturnAlerts } from '../layover/layoverReturnAlerts.ts';

export type LayoverRule = 'none' | 'live' | 'over' | 'unknown';

export function layoverRule(session: SafeReturnSession): LayoverRule {
  if (session.layover) return session.layover.live ? 'live' : 'over';
  // The layover setup names no trip and no plan item, so a timer with one is an ordinary timer.
  return session.layover === null || session.tripId || session.planItemId ? 'none' : 'unknown';
}

export const ARRIVED = "I'm back at the airport";
export const SAFE = "I'm Safe";

/** An answer that does not say it keeps what was known: a timer is tied to its layover when it is set up. */
export function withKnownLayover(next: SafeReturnSession, before: SafeReturnSession | null | undefined): SafeReturnSession {
  if (next.layover !== undefined || before?.id !== next.id || before.layover === undefined) return next;
  const { layoverUnread: _unread, ...rest } = next;
  return { ...rest, layover: before.layover };
}

/** Without a word on the layover, also where "none" was only assumed. */
export function withUnreadLayover(session: SafeReturnSession): SafeReturnSession {
  const { layover: _layover, ...rest } = session;
  return { ...rest, layoverUnread: true };
}

const LAYOVER_LIMIT_MS = 10_000;

/** A layover id, null for a timer of no running layover, undefined when that is not known. */
async function readLayoverOf(timerId: string): Promise<string | null | undefined> {
  const live = await getActiveLayoverSession();
  if (!live) return undefined;
  if (live.session === null) return null;
  if (!live.session?.id) return undefined;
  const product = await getLayoverSafeReturnProduct(live.session.id);
  if (product.session?.id === timerId) return live.session.id;
  return product.available || product.reason === 'layover_safe_return_disabled' ? null : undefined;
}

/**
 * Asks the running layover about a timer whose reading does not name one: an older server, or one that could not
 * tell. Every new reading asks once more while the answer is open. `session` is null when there is nothing to ask.
 * `onFound` gets a clear answer; only an older server's silence lets "no running layover" count as "no layover".
 */
export function useAskedLayover(session: SafeReturnSession | null, onFound: (timerId: string, layover: SafeReturnSession['layover']) => void) {
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const attempt = useRef(0);
  const check = useCallback(() => {
    const ticket = ++attempt.current;
    if (!session) return;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<undefined>(resolve => { limit = setTimeout(() => resolve(undefined), LAYOVER_LIMIT_MS); });
    void Promise.race([readLayoverOf(session.id).catch(() => undefined), tooLong]).then(answer => {
      clearTimeout(limit);
      if (ticket !== attempt.current) return;
      if (answer) onFound(session.id, { id: answer, live: true });
      else if (answer === null && !session.layoverUnread) onFound(session.id, null);
      else setFailedFor(session.id);
    });
  }, [session, onFound]);
  useEffect(() => { check(); return () => { ++attempt.current; }; }, [check]);
  return { failed: session !== null && failedFor === session.id, check };
}

export interface ArrivalResult { ok: boolean; reason?: string }

/**
 * The report of an arrival has no time limit of its own. On a stalled connection the person would get no answer,
 * and every button of the timer would stay locked. An answer that comes later still closes the timer.
 */
const ARRIVAL_LIMIT_MS = 20_000;
export async function withinArrivalLimit(arrival: Promise<ArrivalResult>): Promise<ArrivalResult> {
  let limit: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<ArrivalResult>(resolve => { limit = setTimeout(() => resolve({ ok: false }), ARRIVAL_LIMIT_MS); });
  try { return await Promise.race([arrival, tooLong]); } finally { clearTimeout(limit); }
}

/** Reports the arrival at the airport, which closes the timer. Undefined unless its layover runs. */
export function useLayoverArrival(session: SafeReturnSession): (() => Promise<ArrivalResult>) | undefined {
  // One name for the arrival, so that a repeated press is not a second arrival.
  const operation = useRef<string | null>(null);
  const layoverId = session.layover?.live ? session.layover.id : null;
  const arrive = useCallback(async (): Promise<ArrivalResult> => {
    if (!layoverId) return { ok: false };
    operation.current ??= `safe-return-arrival-${Date.now()}`;
    const result = await reportLayoverCheckpoint(layoverId, 'AIRPORT_REENTRY', operation.current);
    if (!result.ok) return { ok: false, ...(result.reason === 'ended' && { reason: 'layover_ended' }) };
    void cancelReturnAlerts(layoverId).catch(() => {}); // set by the layover's page, which may not be open: nobody has to head back any more
    return result.safeReturn?.ok === true && result.safeReturn.closed === true ? { ok: true } : { ok: false, reason: 'arrival_saved_timer_open' };
  }, [layoverId]);
  return layoverId ? arrive : undefined;
}
