/** The Trust half of services/moderation/returningAccounts.ts: the low score somebody begins with who was banned before, the
 * limits while the team looks, and taking both back. Every step can be repeated.
 *
 * A new account has no score. One event in one category gives exactly the score that is wanted, because the whole score
 * leaves out what is not measured: five points of the score are one of the event (TrustScoreService). What somebody does
 * well raises it from the first day. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger.js';
import { recordTrustEvent } from './TrustEventService.js';
import { createCap, liftCapsBySourceEvents } from './TrustCapService.js';
import { applyRestriction, type RestrictionType } from './TrustRestrictionService.js';
import { recalculateTrustScore } from './TrustScoreService.js';

/** On the event, its limit, and the restrictions. */
export const RETURNING = 'returning_after_ban';
/** For so long nothing lifts the safety part of the score above the start, not even a checked identity. */
export const LIMIT_DAYS = 90;
/** What needs other people in person or alone, while the team looks at a phone number that somebody else may have by now. */
export const LIMITED: readonly RestrictionType[] = ['hosting', 'private_plan_access', 'messaging', 'location_plan_join'];

const read = <T>({ data, error }: { data: T; error: any }, what: string): NonNullable<T> => {
  if (error || !data) throw new Error(`${what} could not be read or written: ${error?.message ?? error?.code ?? 'no answer'}`);
  return data;
};
const eventsOf = async (db: SupabaseClient, userId: string, matchId: string) =>
  read<any[] | null>(await db.from('trust_events').select('id, status').eq('user_id', userId).eq('event_type', RETURNING).eq('source_id', matchId), 'the start score');

/** Begins with `score`. Throws when the trust engine is off or did not answer, so that nobody is taken for done. */
export async function beginLow(db: SupabaseClient, { userId, matchId, score, offence }: { userId: string; matchId: string; score: number; offence: string }): Promise<string> {
  let eventId = (await eventsOf(db, userId, matchId)).find(event => event.status !== 'dismissed')?.id as string | undefined;
  if (!eventId) {
    // `moderate` counts at once. `serious` would wait for somebody to confirm it.
    const recorded = await recordTrustEvent(db, { userId, eventType: RETURNING, category: 'respect_safety', delta: (score - 50) / 5, severity: 'moderate', sourceType: RETURNING, sourceId: matchId, dedupWindowHours: 1, metadata: { offence } });
    if (!recorded.eventId) throw new Error(`the start score was not recorded: ${recorded.skipReason ?? 'no reason given'}`);
    eventId = recorded.eventId;
  }
  const limits = read<any[] | null>(await db.from('trust_caps').select('id').eq('user_id', userId).eq('source_event_id', eventId).limit(1), 'the limit of the score');
  if (limits.length === 0) await createCap(db, { userId, category: 'respect_safety', ceilingScore: score, reasonCode: RETURNING, sourceEventId: eventId, expiresAt: new Date(Date.now() + LIMIT_DAYS * 86_400_000).toISOString() });
  await recalculateTrustScore(db, userId);
  return eventId;
}

/** Takes the low start back: the event, its limit, and the score. */
export async function takeBackLowStart(db: SupabaseClient, { userId, matchId, by }: { userId: string; matchId: string; by: string }): Promise<void> {
  const ids = (await eventsOf(db, userId, matchId)).map(event => event.id as string);
  if (ids.length === 0) return;
  read(await db.from('trust_events').update({ status: 'dismissed', reviewed_by: by, reviewed_at: new Date().toISOString() }).in('id', ids).select('id'), 'the start score');
  if ((await liftCapsBySourceEvents(db, ids, by)).failed) throw new Error('the limit of the score was not lifted');
  await recalculateTrustScore(db, userId);
}

/** The limits while the team looks. */
export async function limitMeanwhile(db: SupabaseClient, userId: string): Promise<void> {
  const there = read<any[] | null>(await db.from('trust_restrictions').select('restriction_type').eq('user_id', userId).eq('reason', RETURNING).is('lifted_at', null), 'the limits');
  for (const restrictionType of LIMITED) if (!there.some(row => row.restriction_type === restrictionType)) await applyRestriction(db, { userId, restrictionType, reason: RETURNING });
}
export async function liftLimits(db: SupabaseClient, userId: string, by: string): Promise<void> {
  read(await db.from('trust_restrictions').update({ lifted_at: new Date().toISOString(), lifted_by: by }).eq('user_id', userId).eq('reason', RETURNING).is('lifted_at', null).select('id'), 'the limits');
}

/** After an objection was upheld and the event is dismissed: its limit goes, and the score is worked out again. Neither may
 * take the decision back, so a failure is logged. The maintenance run works the score out later as well. True when a limit went. */
export async function undoDismissedEvent(db: SupabaseClient, { userId, eventId, by }: { userId: string; eventId: string; by: string | null }): Promise<boolean> {
  let lifted = false;
  try {
    const limits = await liftCapsBySourceEvents(db, [eventId], by); lifted = limits.lifted > 0;
    if (limits.failed) logger.error({ userId, eventId }, 'an objection was upheld, and the limit of the score still stands');
    await recalculateTrustScore(db, userId);
  } catch (err) { logger.error({ err, userId, eventId }, 'an objection was upheld, and the score was not worked out again'); }
  return lifted;
}
