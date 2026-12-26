/** What is over and may be taken out, and taking it out. Planning brief of 26 December 2026, page 5.
 *
 * THE PLAN only reads and counts. TAKING OUT needs the switch `retention_execution_enabled`, every proof for all five countries
 * and the owner's command. The database asks for all three itself, once more for every single record (retention_apply), and it
 * knows only the five things below. No record about money is among them: when one of those is over is only calculated
 * (lib/markets/retentionRules.ts), and never carried out.
 *
 * A read that fails stops the plan for that kind. Nothing is ever taken for "over" because it could not be read. */
import { logger as rootLogger } from '../../lib/logger.js';
import { keepUntil, type KeepAnswer, type RecordKind } from '../../lib/markets/retentionRules.js';
import type { Market } from '../../lib/markets/markets.js';
import { marketFeatureState } from '../markets/activation.js';

const logger = rootLogger.child({ service: 'retention' });
const PAGE = 500, MOST = 5_000;
export interface Due { table: string; id: string; action: 'strip' | 'delete'; rule: RecordKind }
export interface Plan { due: Due[]; unreadable: string[]; more: boolean }
/** Each kind: where it is, which ones could be over by `now`, and which rule says so. */
const KINDS: ReadonlyArray<{ table: string; action: Due['action']; rule: RecordKind; read: (sc: any, before: (rule: RecordKind) => string, from: number) => any; id?: (row: any) => string }> = [
  { table: 'telegraph_report_evidence', action: 'strip', rule: 'alert_excerpt', read: (sc, before, from) => sc.from('telegraph_report_evidence').select('id, reports!inner(status, reviewed_at)').eq('reports.status', 'dismissed').lte('reports.reviewed_at', before('alert_excerpt')).or('body_snapshot.not.is.null,media_url_snapshot.not.is.null,context.not.is.null').order('id').range(from, from + PAGE - 1) },
  { table: 'reports', action: 'strip', rule: 'alert_excerpt', read: (sc, before, from) => sc.from('reports').select('id').eq('status', 'dismissed').lte('reviewed_at', before('alert_excerpt')).or('reason_detail.not.is.null,moderation_notes.not.is.null,notes.not.is.null').order('id').range(from, from + PAGE - 1) },
  { table: 'reports', action: 'delete', rule: 'alert_decision', read: (sc, before, from) => sc.from('reports').select('id').eq('status', 'dismissed').lte('reviewed_at', before('alert_decision')).order('id').range(from, from + PAGE - 1) },
  { table: 'privacy_requests', action: 'strip', rule: 'alert_excerpt', read: (sc, before, from) => sc.from('privacy_requests').select('id').lte('closed_at', before('alert_excerpt')).not('statement', 'is', null).order('id').range(from, from + PAGE - 1) },
  { table: 'privacy_requests', action: 'delete', rule: 'privacy_request_log', read: (sc, before, from) => sc.from('privacy_requests').select('id').lte('closed_at', before('privacy_request_log')).order('id').range(from, from + PAGE - 1) },
];
/** The latest closing day that is over by now under a rule. Found by asking the rule itself, so both can never differ. */
export function closedBefore(rule: RecordKind, now: Date): string {
  const length = (() => { const start = new Date(Date.UTC(2024, 0, 1)), answer = keepUntil([{ market: rule === 'privacy_request_log' ? 'US' : 'any', record: rule }], { closed: start }); if (answer.until === null) throw new Error(`no rule for ${rule}`); return answer.until.getTime() - start.getTime(); })();
  return new Date(now.getTime() - length).toISOString();
}
export async function planRetention(sc: any, now: Date = new Date()): Promise<Plan> {
  const plan: Plan = { due: [], unreadable: [], more: false };
  for (const { table, action, rule, read } of KINDS) for (let from = 0; ; from += PAGE) {
    if (from >= MOST) { plan.more = true; break; }
    const { data, error } = await read(sc, (of: RecordKind) => closedBefore(of, now), from);
    if (error || !Array.isArray(data)) { plan.unreadable.push(`${table}.${action}`); logger.error({ table, action, code: error?.code }, 'retention: could not be read, so nothing of it counts as over'); break; }
    plan.due.push(...data.map((row: any) => ({ table, id: row.id as string, action, rule })));
    if (data.length < PAGE) break;
  }
  return plan;
}

export interface Done { ran: boolean; why?: 'off' | 'not_ready' | 'unknown'; planned: number; results: Record<string, number>; failed: number; unreadable: string[] }
const apply = async (sc: any, { table, id, action }: Pick<Due, 'table' | 'id' | 'action'>, again: boolean): Promise<string> => {
  let answer: any; try { answer = await sc.rpc('retention_apply', { p_table: table, p_id: id, p_action: action, p_again: again }); } catch (err) { answer = { data: null, error: { code: 'unreachable', err } }; }
  if (!answer.error && typeof answer.data === 'string') return answer.data;
  const code = String(answer.error?.code ?? 'no_answer'); logger.error({ table, action, code }, 'retention: one record could not be taken out. It is tried again');
  const noted = await sc.rpc('retention_failed', { p_table: table, p_id: id, p_action: action, p_code: code }).then((said: any) => !said.error, () => false); if (!noted) logger.error({ table, action }, 'retention: the failure could not be written down either');
  return 'failed';
};
/** Once a day. While it is off it does not even read. */
export async function runRetention(sc: any, now: Date = new Date()): Promise<Done> {
  const state = await marketFeatureState(sc, 'retention'), done: Done = { ran: false, planned: 0, results: {}, failed: 0, unreadable: [] };
  if (state !== 'on') return { ...done, why: state };
  done.ran = true; const plan = await planRetention(sc, now); done.planned = plan.due.length; done.unreadable = plan.unreadable;
  // One that failed waits until its next try.
  const { data: waiting, error } = await sc.from('retention_failures').select('table_name, record_id, action').gt('next_try_at', now.toISOString()).limit(MOST);
  if (error) { done.unreadable.push('retention_failures'); return done; }
  const later = new Set((waiting as any[]).map(row => `${row.table_name}|${row.record_id}|${row.action}`));
  for (const each of plan.due) { const said = later.has(`${each.table}|${each.id}|${each.action}`) ? 'waiting' : await apply(sc, each, false); done.results[said] = (done.results[said] ?? 0) + 1; }
  const { error: forgot } = await sc.rpc('records_forget'); if (forgot) done.unreadable.push('records_forget');
  done.failed = done.results.failed ?? 0; return done;
}
/** After a backup was restored: what had been taken out is there again, and goes again. The database finds each one in its list. */
export async function replayAfterRestore(sc: any): Promise<Done> {
  const state = await marketFeatureState(sc, 'retention'), done: Done = { ran: false, planned: 0, results: {}, failed: 0, unreadable: [] };
  if (state !== 'on') return { ...done, why: state };
  done.ran = true;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sc.from('retention_tombstones').select('table_name, record_id, action').order('done_at').order('record_id').order('action').range(from, from + PAGE - 1);
    if (error) { done.unreadable.push('retention_tombstones'); break; }
    for (const row of data as any[]) { const said = await apply(sc, { table: row.table_name, id: row.record_id, action: row.action }, true); done.results[said] = (done.results[said] ?? 0) + 1; done.planned++; }
    if ((data as any[]).length < PAGE) break;
  }
  done.failed = done.results.failed ?? 0; return done;
}

/** When a record about money is over, for somebody who has to know. An answer and never an action. */
export const moneyRecordUntil = (assigned: readonly { market: Market; record: RecordKind }[], days: Parameters<typeof keepUntil>[1], condition: Parameters<typeof keepUntil>[2] = {}): KeepAnswer => keepUntil(assigned, days, condition);
