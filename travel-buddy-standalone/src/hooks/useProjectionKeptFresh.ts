/**
 * Keeps an open Passport verified.
 *
 * What a visitor may do (follow, message, invite), and where the traveler is now, count for half a minute after the
 * server said it (passportProjectionCache). Then they are taken away, and nobody asked again: whoever read a Passport
 * for longer than that lost its buttons for good. This asks again shortly before the end, only while the page is in
 * front, and at once when somebody comes back to it.
 *
 * It decides nothing itself. A person who was blocked or shut out meanwhile gets no answer they may see, and the
 * projection then drops everything, the buttons included, at that moment.
 */
import { useEffect, useRef } from 'react';
import { useMediaSurfaceActivity } from './useMediaSurfaceActivity.ts';
import type { UsePassportProjectionResult } from './usePassportProjection.ts';
import { VOLATILE_TTL_MS, volatileDeadline } from './passportProjectionCache.ts';

/** So early that the next answer is there before the last one ends. */
const LEAD_MS = 5_000;
const EVERY_MS = VOLATILE_TTL_MS - LEAD_MS;

/** When to ask again after an answer that came now. Something in it may end sooner: a place, an hour of being free. */
function nextAsk(data: UsePassportProjectionResult['data'], now: number): number {
  const end = data ? volatileDeadline({ data, fetchedAt: now }) : NaN;
  return end > now && end < now + EVERY_MS ? Math.max(now + LEAD_MS, end + 250) : now + EVERY_MS;
}

export function useProjectionKeptFresh(projection: UsePassportProjectionResult, enabled: boolean): void {
  const { active } = useMediaSurfaceActivity(() => {});
  const { data, error, loading, reload } = projection;
  // Every answer brings an identity of its own, and keeps it when its short-lived half has ended.
  const answer = loading ? null : data?.identity ?? error;
  const askAt = useRef(0);
  // Counted from the answer, also while the page is behind another. Not from a change of `data`: its end is one.
  useEffect(() => { if (answer) askAt.current = nextAsk(data, Date.now()); }, [answer]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!enabled || !active || !answer) return;
    const timer = setTimeout(reload, Math.max(0, askAt.current - Date.now()));
    return () => clearTimeout(timer);
  }, [enabled, active, answer, reload]);
}
