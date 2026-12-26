/** Once an hour, for the five planned countries: what is late, and what has ended. Once a day: what may be taken out.
 *
 *  - Ending: a case, a restriction or a record of a comparison that is over ends in the database (safety_forget). This also
 *    runs after a stop, because otherwise something would last longer than it may. There is nothing to end while none of it was
 *    ever switched on.
 *  - Late: child safety duties, objections and matches that nobody has answered in time. It says how many, and nobody's name.
 *  - Lines for a restored database: what ended or was taken out since the last look goes into the log of the server as well,
 *    because the list in the database is as old as the backup (retentionPlan.ts, replayAfterRestore).
 *  - Taking out: services/retention/retentionPlan.ts, which does not even read while its switch is off.
 *
 * On a database without the five proposals each question comes back as unknown, and that is no failure. */
import { boundedServiceFetch } from './boundedServiceFetch.js';
import { logger } from './logger.js';
import { getServiceClient } from './supabase.js';
import { restoreLines, runRetention, type Done } from '../services/retention/retentionPlan.js';

const HOUR = 3_600_000, FIRST_MS = 10 * 60_000, DAY = 24 * HOUR, ABSENT = new Set(['PGRST202', 'PGRST205', '42883', '42P01']);
export interface HourResult { ended: number; late: { childSafety: number; objections: number; matches: number; bans: number }; retention: Done | null }
const state = { lastAttemptAt: null as string | null, lastSuccessAt: null as string | null, consecutiveFailures: 0, last: null as HourResult | null, retentionAt: 0, linesUpTo: 0 };
export const getFiveMarketsJobStatus = () => ({ ...state });

async function ask<T>(asked: PromiseLike<{ data: unknown; error: any }>, what: string, unknown: T): Promise<T> {
  const { data, error } = await asked; if (!error) return data as T;
  if (ABSENT.has(error.code)) return unknown; throw new Error(`${what}: ${error.code ?? 'no answer'}`);
}
export async function runFiveMarketsJob(sc: any = getServiceClient(boundedServiceFetch()), now: number = Date.now()): Promise<ReturnType<typeof getFiveMarketsJobStatus>> {
  state.lastAttemptAt = new Date(now).toISOString();
  try {
    if (!sc) throw new Error('Service unavailable');
    // Each part is tried, also when another one fails.
    const failed: unknown[] = [], part = async <T>(run: () => Promise<T>, otherwise: T): Promise<T> => { try { return await run(); } catch (err) { failed.push(err); return otherwise; } };
    const childSafety = await part(() => ask(sc.rpc('child_safety_overdue'), 'child safety duties', 0), 0), ended = await part(() => ask(sc.rpc('safety_forget'), 'what is over', 0), 0), numbers = await part(() => ask<Record<string, number>>(sc.rpc('safety_review_numbers'), 'what is late', {}), {});
    let retention: Done | null = null;
    if (now - state.retentionAt >= DAY) { retention = await part<Done | null>(() => runRetention(sc, new Date(now)), null); if (retention) state.retentionAt = now; if (retention && retention.failed + retention.unreadable.length > 0) failed.push(new Error('retention is not finished')); }
    // From a little earlier than the last line on, and after a start of the server a day back: the same line twice does no harm.
    const lines = await part(() => restoreLines(sc, new Date(state.linesUpTo ? state.linesUpTo - 5 * 60_000 : now - DAY)), null); if (lines) { for (const line of lines) logger.info({ restoreLine: line }, 'five countries: keep this line as long as any backup lives'); state.linesUpTo = now; } else failed.push(new Error('what ended could not be written down for a restored database'));
    const late = { childSafety, objections: numbers.reviews_overdue ?? 0, matches: numbers.matches_overdue ?? 0, bans: numbers.bans_overdue ?? 0 }; state.last = { ended, late, retention };
    if (late.childSafety > 0) logger.error({ late }, 'child safety: a duty is late. A trained person has to act now'); else if (late.objections + late.matches > 0) logger.warn({ late }, 'five countries: somebody waits for an answer longer than promised');
    if (failed.length > 0) throw failed[0];
    state.lastSuccessAt = new Date(now).toISOString(); state.consecutiveFailures = 0;
  } catch (err) { state.consecutiveFailures++; logger.warn({ err }, 'the hourly look for the five countries failed'); }
  return getFiveMarketsJobStatus();
}
export function fiveMarketsJobDetail(last: HourResult | null = state.last): string | undefined {
  if (!last) return undefined; const { childSafety, objections, matches, bans } = last.late;
  return childSafety + objections + matches + bans === 0 ? 'nothing is late' : `late: ${childSafety} child safety duties, ${objections} objections, ${matches} matches, ${bans} bans to look at again`;
}
let timer: ReturnType<typeof setTimeout> | null = null, generation = 0;
export function startFiveMarketsJob(): void {
  if (timer) return;
  const mine = ++generation, tick = () => { void runFiveMarketsJob().finally(() => { if (mine === generation) { timer = setTimeout(tick, HOUR); timer.unref?.(); } }); };
  timer = setTimeout(tick, FIRST_MS); timer.unref?.();
}
export function stopFiveMarketsJob(): void { generation++; if (timer) clearTimeout(timer); timer = null; }
