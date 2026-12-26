/** What is over and may be taken out, and taking it out. Planning brief of 26 December 2026, page 5.
 *
 * THE PLAN only reads and counts. TAKING OUT needs the switch `retention_execution_enabled`, every proof for all five countries
 * and the owner's command. The database asks for all three itself, once more for every single record (retention_apply), and it
 * knows only the things below. No record about money is among them: when one of those is over is only calculated
 * (lib/markets/retentionRules.ts), and never carried out.
 *
 * A read that fails stops the plan for that kind. Nothing is ever taken for "over" because it could not be read. */
import { logger as rootLogger } from '../../lib/logger.js';
import { DISMISSED_REPORT_STATUSES } from '../../lib/moderationCounts.js';
import { isOwnStoredFile } from '../../lib/mediaPathOwnership.js';
import { postMediaStorageRef } from '../../lib/media/postMediaModerationHold.js';
import { keepUntil, type KeepAnswer, type RecordKind } from '../../lib/markets/retentionRules.js';
import type { Market } from '../../lib/markets/markets.js';
import { marketFeatureState } from '../markets/activation.js';

const logger = rootLogger.child({ service: 'retention' });
const PAGE = 500, MOST = 5_000;
export interface Due { table: string; id: string; action: 'strip' | 'delete'; rule: RecordKind }
export interface Plan { due: Due[]; unreadable: string[]; more: boolean }
/** Each kind: where it is, which ones could be over by `now`, and which rule says so. */
const KINDS: ReadonlyArray<{ table: string; action: Due['action']; rule: RecordKind; read: (sc: any, before: (rule: RecordKind) => string, from: number) => any }> = [
  { table: 'telegraph_report_evidence', action: 'strip', rule: 'alert_excerpt', read: (sc, before, from) => sc.from('telegraph_report_evidence').select('id, reports!inner(status, reviewed_at)').in('reports.status', DISMISSED_REPORT_STATUSES as string[]).lte('reports.reviewed_at', before('alert_excerpt')).or('body_snapshot.not.is.null,media_url_snapshot.not.is.null,context.not.is.null').order('id').range(from, from + PAGE - 1) },
  { table: 'reports', action: 'strip', rule: 'alert_excerpt', read: (sc, before, from) => sc.from('reports').select('id').in('status', DISMISSED_REPORT_STATUSES as string[]).lte('reviewed_at', before('alert_excerpt')).or('reason_detail.not.is.null,moderation_notes.not.is.null,notes.not.is.null').order('id').range(from, from + PAGE - 1) },
  { table: 'report_evidence', action: 'strip', rule: 'alert_excerpt', read: (sc, before, from) => sc.from('report_evidence').select('id, reports!inner(status, reviewed_at)').in('reports.status', DISMISSED_REPORT_STATUSES as string[]).lte('reports.reviewed_at', before('alert_excerpt')).not('content_ref', 'is', null).order('id').range(from, from + PAGE - 1) },
  { table: 'moderation_reports', action: 'strip', rule: 'alert_excerpt', read: (sc, before, from) => sc.from('moderation_reports').select('id').in('status', DISMISSED_REPORT_STATUSES as string[]).lte('resolved_at', before('alert_excerpt')).or('details.not.is.null,resolver_note.not.is.null,image_url.not.is.null').order('id').range(from, from + PAGE - 1) },
  { table: 'moderation_reports', action: 'delete', rule: 'alert_decision', read: (sc, before, from) => sc.from('moderation_reports').select('id').in('status', DISMISSED_REPORT_STATUSES as string[]).lte('resolved_at', before('alert_decision')).order('id').range(from, from + PAGE - 1) },
  { table: 'reports', action: 'delete', rule: 'alert_decision', read: (sc, before, from) => sc.from('reports').select('id').in('status', DISMISSED_REPORT_STATUSES as string[]).lte('reviewed_at', before('alert_decision')).order('id').range(from, from + PAGE - 1) },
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
const apply = async (sc: any, { table, id, action }: Pick<Due, 'table' | 'id' | 'action'>): Promise<string> => {
  let answer: any; try { answer = await sc.rpc('retention_apply', { p_table: table, p_id: id, p_action: action, p_again: false }); } catch (err) { answer = { data: null, error: { code: 'unreachable', err } }; }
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
  for (const each of plan.due) { const said = later.has(`${each.table}|${each.id}|${each.action}`) ? 'waiting' : await apply(sc, each); done.results[said] = (done.results[said] ?? 0) + 1; }
  const { error: forgot } = await sc.rpc('records_forget'); if (forgot) done.unreadable.push('records_forget');
  if (!await removeFilesOfHoldsThatAreOver(sc)) done.unreadable.push('legal_hold_files');
  if (!await removePhotosOfReports(sc)) done.unreadable.push('retention_files');
  done.failed = done.results.failed ?? 0; return done;
}
/** The copies that a legal hold made of files, once it is over. */
async function removeFilesOfHoldsThatAreOver(sc: any): Promise<boolean> {
  const { data, error } = await sc.rpc('legal_hold_files_over'); if (error || !Array.isArray(data)) return false;
  let all = true;
  for (const { hold, files } of data as { hold: string; files: { bucket: string; path: string }[] }[]) {
    let gone = true;
    for (const bucket of new Set(files.map(file => file.bucket))) { const paths = files.filter(file => file.bucket === bucket).map(file => file.path), answer = await sc.storage.from(bucket).remove(paths).catch((err: unknown) => ({ error: err })); if (answer.error) gone = false; }
    if (gone) { const said = await sc.rpc('legal_hold_files_gone', { p_hold: hold }); if (said.error) gone = false; } if (!gone) { all = false; logger.error({ hold }, 'legal hold: its copies could not be removed. It is tried again tomorrow'); }
  }
  return all;
}

/** The photos of reports whose words are gone. Only a file of the person who sent the report, and only one that no post shows. */
async function removePhotosOfReports(sc: any): Promise<boolean> {
  const { data, error } = await sc.rpc('retention_files_due'); if (error || !Array.isArray(data)) return false;
  let all = true;
  for (const { id, ref, owner } of data as { id: string; ref: string; owner: string | null }[]) {
    const file = postMediaStorageRef(ref); let settled = file.kind !== 'object' || (owner !== null && !isOwnStoredFile(file.bucket, file.path, owner)); // not one of ours to remove
    if (!settled && file.kind === 'object') {
      const used = await sc.from('post_media').select('id').eq('storage_path', file.path).limit(1);
      if (!used.error && used.data.length > 0) settled = true; else if (!used.error) settled = !(await sc.storage.from(file.bucket).remove([file.path]).catch((err: unknown) => ({ error: err }))).error;
    }
    if (settled && !(await sc.rpc('retention_file_gone', { p_id: id })).error) continue;
    all = false; logger.error({ file: id }, 'retention: the photo of a report could not be removed. It is tried again tomorrow');
  }
  return all;
}

// ── After a backup was restored ─────────────────────────────────────────────
export interface RestoreLine { table: string; id: string; action: string; at: string }
/** What has ended or was taken out since then. The hourly job writes each line into the log of the server, because the list in the
 * database is as old as the backup once it is restored. How long the log lives has to be longer than the oldest backup, and
 * somebody has to confirm that (requirement `backups_expire`). */
export async function restoreLines(sc: any, since: Date): Promise<RestoreLine[] | null> { const { data, error } = await sc.rpc('restore_list', { p_since: since.toISOString() }); return Array.isArray(data) ? data : error && ['PGRST202', '42883'].includes(error.code) ? [] : null; } // null: it could not be read
/** On the restored database: `lines` from the log of the server, and what the database still knows itself. A case that was wrong ends
 * again whatever is switched off. Records are taken out again only while the retention is on. */
export async function replayAfterRestore(sc: any, lines: readonly RestoreLine[] = []): Promise<Done> {
  const done: Done = { ran: true, planned: 0, results: {}, failed: 0, unreadable: [] }, on = await marketFeatureState(sc, 'retention') === 'on', known = await restoreLines(sc, new Date(0));
  if (known === null) done.unreadable.push('restore_list');
  const all = new Map([...(known ?? []), ...lines].map(line => [`${line.table}|${line.id}|${line.action}`, line]));
  for (const line of all.values()) {
    const ending = ['safety_cases', 'safety_restrictions', 'matching_exclusions'].includes(line.table); done.planned++; let said = 'waits_for_the_switch';
    if (ending || on) { let answer: any; try { answer = await sc.rpc('restore_replay', { p: line }); } catch (err) { answer = { data: null, error: { code: 'unreachable', err } }; } said = answer.error ? 'failed' : String(answer.data); if (answer.error) logger.error({ table: line.table, code: answer.error.code }, 'restore: one line could not be done again'); }
    done.results[said] = (done.results[said] ?? 0) + 1;
  }
  done.failed = done.results.failed ?? 0; return done;
}

/** When a record about money is over, for somebody who has to know. An answer and never an action. */
export const moneyRecordUntil = (assigned: readonly { market: Market; record: RecordKind }[], days: Parameters<typeof keepUntil>[1], condition: Parameters<typeof keepUntil>[2] = {}): KeepAnswer => keepUntil(assigned, days, condition);
