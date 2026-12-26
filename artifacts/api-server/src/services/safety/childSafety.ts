/** Child safety incidents (child_safety.sql, lib/markets/childSafetyDuties.ts). Planning brief of 26 December 2026, question 10.
 *
 * Opening one blocks the upload at once and holds its files. Everything after that is done by a trained person: deciding what it
 * is, reporting it in the channel of the authority, and moving the evidence out of the account. NOTHING IN HERE SENDS A REPORT,
 * looks at content, copies it or writes about it.
 *
 * A new incident needs the switch and every proof. What was opened can always be worked on, and stays held after a stop. */
import { randomBytes } from 'node:crypto';
import { logger as rootLogger } from '../../lib/logger.js';
import { dutiesOf } from '../../lib/markets/childSafetyDuties.js';
import { isMarket, marketOf, type Market } from '../../lib/markets/markets.js';
import { resolveContentOwner } from '../../lib/contentOwner.js';
import { postMediaStorageRef } from '../../lib/media/postMediaModerationHold.js';
import { photosOfReport } from '../../lib/reportPhotos.js';
import { marketFeatureState } from '../markets/activation.js';

const logger = rootLogger.child({ service: 'childSafety' });
export type Subject = 'media_asset' | 'post' | 'message' | 'user' | 'event' | 'other';
export interface OpenInput { source: 'member_report' | 'upload_review' | 'staff'; subjectType: Subject; subjectId: string; accountId?: string | null; reportId?: string | null; markets?: Market[]; dangerNow?: boolean; by: string | null; /** Hide it before anybody has looked. Yes, unless something else is said. */ block?: boolean }
export type Outcome<T> = { ok: true; value: T } | { ok: false; why: 'off' | 'not_trained' | 'refused' | 'failed'; message: string };
const no = (why: 'off' | 'not_trained' | 'refused' | 'failed', message: string): { ok: false; why: typeof why; message: string } => ({ ok: false, why, message });
const SAYS: ReadonlyArray<[string, ReturnType<typeof no>]> = [
  ['market_feature_not_ready', no('off', 'The desk is switched off until everything is confirmed for all five countries.')], ['child_safety_not_trained', no('not_trained', 'Only a trained person can do this, and nobody about themselves.')],
  ['child_safety_reference_missing', no('refused', 'Enter the number that the authority gave.')], ['child_safety_still_held', no('refused', 'A report is missing or a period is not over yet.')], ['child_safety_not_all_preserved', no('refused', 'Not every file was moved. Nothing was closed.')],
  ['child_safety_nothing_preserved', no('refused', 'There was no file to move. Write down where the evidence is, in at least ten letters.')], ['child_safety_incomplete', no('refused', 'It is not known yet whose account it is, or which files belong to it. Find that out first.')], ['violates check constraint', no('refused', 'Say why, in at least ten letters, and without describing what is to be seen.')],
];
const said = (error: any) => SAYS.find(([word]) => String(error?.message ?? '').includes(word))?.[1] ?? no('failed', 'It was not carried out. What is held stays held.');
const date = (value: unknown): Date | undefined => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value) : undefined);

type File = { bucket: string; path: string };
/** The files of a message, an event or a report stand there as addresses. The ones of a post and of an upload are found by the
 * database itself. `complete: false`: something could not be read, and the incident says so until somebody has looked again. */
export async function filesOf(sc: any, subjectType: Subject, subjectId: string, reportId?: string | null): Promise<{ files: File[]; complete: boolean }> {
  const files: File[] = []; let complete = true;
  const named = (ref: unknown) => { if (typeof ref !== 'string' || !ref) return; const file = postMediaStorageRef(ref); if (file.kind === 'object') files.push({ bucket: file.bucket, path: file.path }); else if (file.kind === 'unclean') complete = false; };
  const read = async (ask: PromiseLike<{ data: any; error: any }>): Promise<any[]> => { try { const { data, error } = await ask; if (!error) return data ?? []; logger.error({ code: error.code }, 'child safety: the files could not be read'); } catch (err) { logger.error({ err }, 'child safety: the files could not be read'); } complete = false; return []; };
  if (subjectType === 'message') {
    for (const row of await read(sc.from('messages').select('media_url, media_thumbnail_url').eq('id', subjectId))) { named(row.media_url); named(row.media_thumbnail_url); }
  } else if (subjectType === 'event') {
    for (const row of await read(sc.from('events').select('cover_url').eq('id', subjectId))) named(row.cover_url);
    for (const row of await read(sc.from('event_media').select('media_url').eq('event_id', subjectId))) named(row.media_url);
  }
  // A photo that somebody attached to the report can be the same thing once more.
  if (reportId) for (const row of await read(sc.from('moderation_reports').select('image_url, details').eq('id', reportId))) photosOfReport(row).forEach(named);
  return { files: [...new Map(files.map(file => [`${file.bucket}/${file.path}`, file])).values()], complete };
}
const dutiesNow = (incident: any) => dutiesOf((incident.markets as string[]).filter(isMarket), { opened: date(incident.opened_at), reported_by_user: date(incident.reported_by_user_at), known: date(incident.known_at), blocked: incident.known_at ? date(incident.blocked_at) : undefined, submitted: date(incident.submitted_at),
    transaction: incident.known_at ? date(incident.transaction_at) : undefined, order_received: date(incident.order_received_at) }, { byUser: incident.reported_by_user_at !== null });
/** Works out the duties again from what has happened, and stores them. */
async function renewDuties(sc: any, incident: any): Promise<boolean> {
  const { error } = await sc.rpc('child_safety_duties_set', { p_incident: incident.id, p_duties: dutiesNow(incident).map(each => ({ id: each.id, kind: each.kind, due: each.due.toISOString(), ours: each.ours })) });
  if (error) logger.error({ incident: incident.id, code: error.code }, 'child safety: the list of duties could not be stored'); return !error;
}
export async function openIncident(sc: any, input: OpenInput, now: Date = new Date()): Promise<Outcome<{ id: string; reference: string; again: boolean }>> {
  if (await marketFeatureState(sc, 'child_safety') !== 'on') return SAYS[0]![1];
  const found = await filesOf(sc, input.subjectType, input.subjectId, input.reportId);
  const { data, error } = await sc.rpc('child_safety_open', { p: { reference: `CS-${randomBytes(5).toString('hex').toUpperCase()}`, source: input.source, subject_type: input.subjectType, subject_id: input.subjectId, account_id: input.accountId ?? null, report_id: input.reportId ?? null, markets: input.markets ?? [], danger_now: input.dangerNow ?? false, by: input.by, block: input.block ?? true, files: found.files, files_unread: !found.complete } });
  if (error) { logger.error({ code: error.code, source: input.source }, 'child safety: an incident could not be opened'); return said(error); }
  // The first two are due at once, and nobody has to have looked for them.
  const iso = now.toISOString(); await renewDuties(sc, { id: data.id, markets: input.markets ?? [], opened_at: iso, reported_by_user_at: input.source === 'member_report' ? iso : null, known_at: null, blocked_at: null, submitted_at: null, transaction_at: null, order_received_at: null });
  logger.warn({ reference: data.reference, again: data.again }, 'child safety: a trained person has to look now'); return { ok: true, value: data };
}
/** Whether a report of this category goes to the desk. While it is off `child_safety` is filed as an ordinary safety concern. */
export const childSafetyDeskTakes = async (sc: any, category: string): Promise<boolean> => (category === 'child_safety' || category === 'underage') && await marketFeatureState(sc, 'child_safety') === 'on';
const SUBJECTS: Readonly<Record<string, Subject>> = { media: 'media_asset', post: 'post', message: 'message', user: 'user', event: 'event' };
/** `child_safety` hides it at once. `underage` says that somebody looks too young: a trained person looks, and nothing is hidden before.
 * The report is filed already, whatever happens here. The countries of both people count, as far as they are known. */
export async function openFromReport(sc: any, { subjectType, subjectId, reporterId, reportId, category }: { subjectType: string; subjectId: string; reporterId: string; reportId: string; category: string }): Promise<void> {
  try {
    const owner = subjectType === 'user' ? subjectId : await resolveContentOwner(sc, subjectType, subjectId), people = [reporterId, owner].filter((id): id is string => typeof id === 'string');
    const { data } = await sc.from('profiles').select('country_code, home_country, country').in('id', people), markets = [...new Set(((data ?? []) as any[]).map(marketOf).filter((market): market is Market => market !== null))];
    const done = await openIncident(sc, { source: 'member_report', subjectType: SUBJECTS[subjectType] ?? 'other', subjectId, accountId: owner, reportId, markets, by: reporterId, block: category === 'child_safety' });
    if (!done.ok) logger.error({ reportId, why: done.why }, 'child safety: a report was filed and no incident was opened. Somebody has to look at the report now');
  } catch (err) { logger.error({ err, reportId }, 'child safety: a report was filed and no incident was opened. Somebody has to look at the report now'); }
}
export async function readIncidents(sc: any, by: string, id: string | null = null): Promise<Outcome<any[]>> { const { data, error } = await sc.rpc('child_safety_read', { p_by: by, p_incident: id }); return error ? said(error) : { ok: true, value: data }; }
/** One incident, with its duties worked out again: storing them can have failed the last time. */
export async function openOne(sc: any, by: string, id: string): Promise<Outcome<any[]>> {
  const found = await readIncidents(sc, by, id); if (!found.ok || !found.value[0] || !['triage', 'known'].includes(found.value[0].state)) return found;
  // Read again only when something was missing, because every reading is written down.
  const before = new Set((found.value[0].duties as any[]).map(duty => duty.duty_id)), missing = dutiesNow(found.value[0]).some(duty => !before.has(duty.id));
  return missing && await renewDuties(sc, found.value[0]) ? readIncidents(sc, by, id) : found;
}
export type Step = { step: 'decide'; known: boolean; note: string; markets?: Market[] } | { step: 'blocked' } | { step: 'order' } | { step: 'done'; duty: string; reference?: string } | { step: 'close' } | { step: 'complete'; account_id?: string; nobody?: boolean };
export async function takeStep(sc: any, id: string, by: string, step: Step | { step: 'preserved'; moved: Moved[]; evidence?: string }): Promise<Outcome<null>> {
  let sent: object = step;
  if (step.step === 'complete') {
    const before = await readIncidents(sc, by, id); if (!before.ok) return before; if (!before.value[0]) return no('refused', 'There is no such incident.');
    const again = await filesOf(sc, before.value[0].subject_type, before.value[0].subject_id, before.value[0].report_id); sent = { ...step, files: again.files, files_read: again.complete };
  }
  const { data, error } = await sc.rpc('child_safety_step', { p_incident: id, p_by: by, p: sent }); if (error) return said(error);
  if (data !== true) return no('refused', 'This was done already, or there is no such incident.');
  // The database holds everything from what has happened, also without the list. But somebody has to know what is due.
  const now = await readIncidents(sc, by, id); if (!now.ok || !now.value[0] || (now.value[0].state === 'known' && !await renewDuties(sc, now.value[0]))) return no('failed', 'It is stored, but the list of duties could not be renewed. Open the incident again.');
  return { ok: true, value: null };
}

// ── Out of the account, into the restricted place ───────────────────────────
interface Moved { bucket: string; from: string; toBucket: string; to: string }
/** Buckets that nobody can open by an address alone. A file from any other one goes into the first of these. */
const CLOSED = ['post-media', 'generated-media-private'];
async function putBack(sc: any, id: string, moved: Moved[]): Promise<void> {
  for (const back of [...moved].reverse()) { const undone = await sc.storage.from(back.toBucket).move(back.to, back.from, ...(back.toBucket === back.bucket ? [] : [{ destinationBucket: back.bucket }])).catch((err: unknown) => ({ error: err })); if (undone.error) logger.error({ incident: id }, 'child safety: a file is in the restricted place, and its record says otherwise. Look for it by the number of the incident'); }
}
/** Moves every file of the incident to a place that only the server can open (`_retained/`, migration 4041). It is a move and no
 * second copy. When one cannot be moved, what was moved goes back, and the incident stays as it was. */
export async function preserveEvidence(sc: any, id: string, by: string, evidence?: string): Promise<Outcome<null>> {
  const { data: files, error } = await sc.rpc('child_safety_files_of', { p_incident: id, p_by: by }); if (error) return said(error);
  const moved: Moved[] = [];
  for (const [at, file] of (files as { bucket: string; path: string }[]).entries()) {
    const to = `_retained/child-safety/${id}/${at}`, toBucket = CLOSED.includes(file.bucket) ? file.bucket : CLOSED[0]!, answer = await sc.storage.from(file.bucket).move(file.path, to, ...(toBucket === file.bucket ? [] : [{ destinationBucket: toBucket }])).catch((err: unknown) => ({ error: err }));
    if (answer.error) {
      await putBack(sc, id, moved);
      logger.error({ incident: id }, 'child safety: a file could not be moved'); return no('failed', 'A file could not be moved. Everything is where it was and stays held.');
    }
    moved.push({ bucket: file.bucket, from: file.path, toBucket, to });
  }
  const done = await takeStep(sc, id, by, { step: 'preserved', moved, ...(evidence && { evidence }) });
  // Refused by the database: then its records still name the old places, and the files have to be there.
  if (!done.ok && done.why === 'refused') await putBack(sc, id, moved);
  return done;
}
