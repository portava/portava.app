/** The appeals, for administrators: the queue, what each is about, the evidence, the decisions and what they still owe (routes/appeals.ts on the server). */
import { z } from 'zod';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { ModerationReviewError, openedPage, openedPhoto, type OpenedPage, type ReportPhoto } from './reportsAdmin.ts';

export const APPEAL_STATES = ['submitted', 'under_review', 'approved', 'denied'] as const;
export type AppealState = (typeof APPEAL_STATES)[number];
/** `restoration_owed`: approved, and the server lists that what was taken away is still missing. */
export type AppealFilter = AppealState | 'restoration_owed' | 'all';
export type AppealDecision = Exclude<AppealState, 'submitted'>;

/** lib/appealEvidence.ts on the server. One that is not understood is never opened, and does not take the queue away. */
const evidence = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('link'), url: z.string().regex(/^https?:\/\/[^\s/?#]\S*$/i), host: z.string().min(1) }),
  z.object({ kind: z.literal('photo') }),
  z.object({ kind: z.literal('unusable') }),
]).catch({ kind: 'unusable' });
/** lib/appealSubject.ts on the server. */
const about = z.union([
  z.object({ state: z.literal('ok'), title: z.string().nullable(), text: z.string().nullable(), rating: z.number().nullable(), status: z.string().nullable(), photos: z.number().int().nonnegative().nullable() }),
  z.object({ state: z.enum(['not_theirs', 'not_found', 'unavailable', 'unsupported', 'closed']) }),
]).catch({ state: 'unavailable' });
export type AppealAbout = z.infer<typeof about>;
const queued = z.object({
  id: z.string().min(1), targetType: z.string(), targetId: z.string(), reason: z.string(), state: z.enum(APPEAL_STATES),
  appellant: z.object({ handle: z.string().nullable(), displayName: z.string().nullable() }),
  /** `closed`: why this administrator does not decide it. `moderatorId`: who has taken it. */
  about, closed: z.string().nullish(), moderatorId: z.string().nullish(),
  evidence, resolutionNote: z.string().nullable(), createdAt: z.string(),
}).transform(({ state, ...appeal }) => ({ ...appeal, status: state }));
const queuePage = z.object({ page: z.number().int().positive(), total: z.number().int().nonnegative(), appeals: z.array(queued) });

/**
 * What came of an appeal, beside its state. "Approved" alone does not say that anything was given back, so every way it
 * can differ has its own name here. `told`: whether the notice to the person was stored; absent when none was due.
 * `reason` is the server's own text, for the staff.
 */
export type AppealOutcome =
  | { is: 'denied'; told: boolean }
  /** Nothing is owed. `action` names what the approval did, which can also be nothing. */
  | { is: 'done'; action: string; told?: boolean }
  /**
   * `listed`: read from the list of owed restorations, not the answer to a decision. `close`: nothing can be restored, so an
   * administrator can record that. `later`: what a moderator did to the event after the appeal, which stands.
   */
  | { is: 'owed'; crewFull: boolean; retry: boolean; close: boolean; later?: LaterDecision; reason: string; told?: boolean; listed?: true }
  /** An administrator recorded that nothing can be restored. Nothing was restored, and nothing is owed any more. */
  | { is: 'closed'; told: boolean }
  /** Approved, and the list of owed restorations could not be read. */
  | { is: 'unread' }
  /** Refused: the reversal failed, so the appeal was not approved. */
  | { is: 'not_reversed'; reason: string }
  /** Refused: another attempt at an owed restoration failed. It is still owed. */
  | { is: 'not_restored'; reason: string }
  /** Refused: it is about the administrator. */
  | { is: 'own'; reason: string };
export type QueuedAppeal = z.infer<typeof queued> & { outcome?: AppealOutcome };
/** Absent from an older server, which has no way to close an entry either. */
const laterDecision = z.object({ action: z.string(), at: z.string() }).nullish().transform((later) => later ?? undefined);
export type LaterDecision = NonNullable<z.infer<typeof laterDecision>>;
/** An event that nothing can restore can be closed. `because`: why nothing can, for the staff. */
const wayToClose = z.object({ because: z.string().optional() });
const withWhy = (reason: string, close: z.infer<typeof wayToClose> | null | undefined) => (close?.because ? `${reason}. ${close.because}.` : reason);

async function fetchPage(page: number, limit: number, state: AppealState | 'all', context: OwnedApiContext): Promise<{ reports: QueuedAppeal[]; total: number }> {
  const params = new URLSearchParams({ page: String(page), limit: String(limit), ...(state === 'all' ? {} : { state }) });
  const response = await fetchOwnedApi(`/api/appeals?${params}`, context);
  if (!response.ok) throw new Error('The appeals could not be loaded. Check your access and try again.');
  const read = queuePage.safeParse(await response.json().catch(() => null));
  if (!read.success || read.data.page !== page || read.data.appeals.length !== Math.min(limit, Math.max(0, read.data.total - (page - 1) * limit))) {
    throw new Error('The list of appeals was incomplete. Try again.');
  }
  return { reports: read.data.appeals, total: read.data.total };
}

const OWED_PAGE = 200, APPROVED_PAGE = 100; // the most that each list gives at once
const owedPage = z.object({
  page: z.number(), limit: z.literal(OWED_PAGE), scanned: z.number().int().nonnegative(),
  pending: z.array(z.object({ appealId: z.string().min(1), reason: z.string(), retry: z.object({}).nullable(), close: wayToClose.nullish(), laterDecision })),
});
/** The appeals the server can list as owing a restoration (services/appeals/pendingRestorations.ts): these kinds only. */
const LISTED_AS_OWED = ['trip_membership', 'event_membership', 'event'];

/** Every restoration that an approved appeal still owes. It throws when any part of the list cannot be read. */
async function fetchOwed(context: OwnedApiContext): Promise<Map<string, AppealOutcome>> {
  const owed = new Map<string, AppealOutcome>();
  for (let page = 1; ; page += 1) {
    const response = await fetchOwnedApi(`/api/appeals/restorations/pending?page=${page}&limit=${OWED_PAGE}`, context);
    if (!response.ok) throw new Error('The owed restorations could not be loaded. Check your access and try again.');
    const read = owedPage.safeParse(await response.json().catch(() => null));
    if (!read.success || read.data.page !== page) throw new Error('The list of owed restorations was incomplete. Try again.');
    for (const { appealId, reason, retry, close, laterDecision: later } of read.data.pending) {
      owed.set(appealId, { is: 'owed', crewFull: false, retry: retry !== null, close: !!close, later, reason: withWhy(reason, close), listed: true });
    }
    if (read.data.scanned < OWED_PAGE) return owed;
  }
}

/** The owed ones as rows of the queue. The list of what is owed does not say who appealed and why, so they are looked up among the approved. */
async function fetchOwing(context: OwnedApiContext): Promise<{ reports: QueuedAppeal[]; total: number }> {
  const owed = await fetchOwed(context), reports: QueuedAppeal[] = [];
  for (let page = 1; reports.length < owed.size; page += 1) {
    const approved = await fetchPage(page, APPROVED_PAGE, 'approved', context);
    for (const appeal of approved.reports) if (owed.has(appeal.id)) reports.push({ ...appeal, outcome: owed.get(appeal.id) });
    if (reports.length < owed.size && page * APPROVED_PAGE >= approved.total) throw new Error('The queue changed while loading. Try again.');
  }
  return { reports, total: reports.length };
}

/** In the shape of the other administrator queues (screens/admin/reportQueue.tsx): `reports` are the appeals. */
export async function fetchAppealQueue(
  { page, limit, status }: { page: number; limit: number; status: AppealFilter }, context: OwnedApiContext = {},
): Promise<{ reports: QueuedAppeal[]; total: number }> {
  if (status === 'restoration_owed') return fetchOwing(context);
  const { reports, total } = await fetchPage(page, limit, status, context);
  const canOwe = (appeal: QueuedAppeal) => appeal.status === 'approved' && LISTED_AS_OWED.includes(appeal.targetType);
  if (!reports.some(canOwe)) return { reports, total };
  // The queue is still worth showing without this list, but not as if nothing were owed.
  const owed = await fetchOwed(context).catch(() => null);
  return { total, reports: reports.map((appeal) => (canOwe(appeal) ? { ...appeal, outcome: owed ? owed.get(appeal.id) : { is: 'unread' } } : appeal)) };
}

/** The photo of one appeal. Its address lives for a minute, and every call is noted. */
export async function fetchAppealPhotos(id: string, context: OwnedApiContext = {}): Promise<ReportPhoto[]> {
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(id)}/evidence`, context);
  if (!response.ok) throw new Error('Unable to load the photo of this appeal.');
  return [z.object({ photo: openedPhoto }).parse(await response.json()).photo];
}

/** The pictures and videos of what the appeal is about, also of something hidden or taken down. The rules are those of the evidence. */
export async function fetchAppealedPhotos(id: string, context: OwnedApiContext = {}): Promise<OpenedPage> {
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(id)}/photos`, context);
  if (!response.ok) throw new Error('Unable to load the photos of this appeal.');
  return openedPage.parse(await response.json());
}

/** The most the server takes as a note (UpdateAppealSchema). */
export const APPEAL_NOTE_MAX = 2000;

/** An approval takes back what was done before it answers. */
const DECISION_MS = 30_000;

/** What a decision leaves of the row (`decide` in screens/admin/reportQueue.tsx). */
export interface AppealReceipt { report: { status: AppealState }; audit: null; row: { outcome?: AppealOutcome; resolutionNote?: string | null } }
const receipt = (status: AppealState, row: AppealReceipt['row']): AppealReceipt => ({ report: { status }, audit: null, row });

const refusal = z.object({ error: z.string(), message: z.string() });
/** A refusal in which the server says that nothing was decided. After any other the appeal may stand elsewhere, so it throws. */
async function refused(response: Awaited<ReturnType<typeof fetchOwnedApi>>, failed: 'not_reversed' | 'not_restored'): Promise<AppealOutcome> {
  const said = refusal.safeParse(await response.json().catch(() => null)).data;
  if (response.status === 422 && said?.error === 'reversal_failed') return { is: failed, reason: said.message };
  if (response.status === 403 && said?.error.startsWith('own_')) return { is: 'own', reason: said.message };
  if (response.status === 403) throw new ModerationReviewError('Your account may not decide appeals. Nothing was changed.', 409); // the queue stays, as after every refusal that says so
  if (response.status === 409 && said?.error === 'conflict') throw new ModerationReviewError(said.message, 409); // the server says what is the case, such as a colleague who was faster
  if (response.status === 409) throw new ModerationReviewError('This appeal has moved on since you loaded it, so nothing was done. Load the appeals again.', 409);
  throw new Error('The decision could not be confirmed.');
}

const reversal = z.object({
  restored: z.boolean(), reversalAction: z.string(), restorationRequired: z.string().optional(), restorationPending: z.object({ code: z.string() }).optional().catch(undefined),
  restorationClose: wayToClose.optional(), laterDecision,
});
/** What the approval, or another attempt, came to. `restored: false` is a debt only when the server says what is required. */
function cameOf({ restored, reversalAction: action, restorationRequired: reason, restorationPending, restorationClose, laterDecision: later }: z.infer<typeof reversal>, told?: boolean): AppealOutcome {
  if (restored || reason === undefined) return { is: 'done', action, told };
  const crewFull = restorationPending?.code === 'crew_full';
  return { is: 'owed', crewFull, retry: crewFull, close: restorationClose !== undefined, later, reason: withWhy(reason, restorationClose), told };
}

/** PATCH /api/appeals/:id. The note goes to the person who appealed. */
export async function decideAppeal(appeal: QueuedAppeal, state: AppealDecision, note: string, context: OwnedApiContext = {}): Promise<AppealReceipt> {
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(appeal.id)}`, {
    ...context, method: 'PATCH', timeoutMs: DECISION_MS, body: note.trim() ? { state, resolutionNote: note.trim() } : { state },
  });
  if (!response.ok) return receipt(appeal.status, { outcome: await refused(response, 'not_reversed') });
  const stored = z.object({ id: z.literal(appeal.id), state: z.literal(state), resolutionNote: z.string().nullable() });
  const body = await response.json(), { resolutionNote } = stored.parse(body);
  if (state === 'under_review') return receipt(state, { resolutionNote, outcome: undefined });
  const { notified: told } = z.object({ notified: z.boolean() }).parse(body);
  if (state === 'denied') return receipt(state, { resolutionNote, outcome: { is: 'denied', told } });
  return receipt(state, { resolutionNote, outcome: cameOf(reversal.parse(body), told) });
}

/** POST /api/appeals/:id/restoration/retry: another attempt at what an approved appeal still owes. It decides nothing. */
export async function retryRestoration(appeal: QueuedAppeal, context: OwnedApiContext = {}): Promise<AppealReceipt> {
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(appeal.id)}/restoration/retry`, { ...context, method: 'POST', timeoutMs: DECISION_MS });
  if (!response.ok) return receipt(appeal.status, { outcome: await refused(response, 'not_restored') });
  const answer = reversal.extend({ id: z.literal(appeal.id), state: z.literal('approved'), notified: z.boolean().optional() }).parse(await response.json());
  return receipt('approved', { outcome: cameOf(answer, answer.notified) });
}

/**
 * POST /api/appeals/:id/restoration/close: an administrator looked at an event that nothing can restore. What they found
 * goes into the moderation log and stays with the staff. It restores nothing; the person is told that nothing more can be.
 */
export async function closeRestoration(appeal: QueuedAppeal, found: string, context: OwnedApiContext = {}): Promise<AppealReceipt> {
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(appeal.id)}/restoration/close`, { ...context, method: 'POST', timeoutMs: DECISION_MS, body: { found } });
  if (!response.ok) return receipt(appeal.status, { outcome: await refused(response, 'not_restored') });
  const { notified: told } = z.object({ id: z.literal(appeal.id), closed: z.literal(true), notified: z.boolean() }).parse(await response.json());
  return receipt('approved', { outcome: { is: 'closed', told } });
}
