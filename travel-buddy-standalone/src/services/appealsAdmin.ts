/** The appeals, for administrators: the queue, what was given and what it is about, the decision, and what is still to be restored (routes/appeals.ts on the server). */
import { z } from 'zod';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { ModerationReviewError, openedPhoto, type ReportPhoto } from './reportsAdmin.ts';

export const APPEAL_STATES = ['submitted', 'under_review', 'approved', 'denied'] as const;
export type AppealFilter = (typeof APPEAL_STATES)[number] | 'all';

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
const appellant = z.object({ handle: z.string().nullable(), displayName: z.string().nullable() });
const queued = z.object({
  id: z.string().min(1), targetType: z.string(), targetId: z.string(), reason: z.string(), state: z.enum(APPEAL_STATES),
  appellant, about, closed: z.string().nullish(), moderatorId: z.string().nullish(),
  evidence, resolutionNote: z.string().nullable(), createdAt: z.string(),
}).transform(({ state, ...appeal }) => ({ ...appeal, status: state }));
const queuePage = z.object({ page: z.number().int().positive(), total: z.number().int().nonnegative(), appeals: z.array(queued) });
export type QueuedAppeal = z.infer<typeof queued>;

/** In the shape of the other administrator queues (screens/admin/reportQueue.tsx): `reports` are the appeals. */
export async function fetchAppealQueue(
  { page, limit, status }: { page: number; limit: number; status: AppealFilter }, context: OwnedApiContext = {},
): Promise<{ reports: QueuedAppeal[]; total: number }> {
  const params = new URLSearchParams({ page: String(page), limit: String(limit), ...(status === 'all' ? {} : { state: status }) });
  const response = await fetchOwnedApi(`/api/appeals?${params}`, context);
  if (!response.ok) throw new Error('The appeals could not be loaded. Check your access and try again.');
  const read = queuePage.safeParse(await response.json().catch(() => null));
  if (!read.success || read.data.page !== page || read.data.appeals.length !== Math.min(limit, Math.max(0, read.data.total - (page - 1) * limit))) {
    throw new Error('The list of appeals was incomplete. Try again.');
  }
  return { reports: read.data.appeals, total: read.data.total };
}

/** The photo of one appeal. Its address lives for a minute, and every call is noted. */
export async function fetchAppealPhotos(id: string, context: OwnedApiContext = {}): Promise<ReportPhoto[]> {
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(id)}/evidence`, context);
  if (!response.ok) throw new Error('Unable to load the photo of this appeal.');
  return [z.object({ photo: openedPhoto }).parse(await response.json()).photo];
}

/** The pictures of what the appeal is about, also of something hidden. The rules are those of the evidence. */
export async function fetchAppealedPhotos(id: string, context: OwnedApiContext = {}): Promise<ReportPhoto[]> {
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(id)}/photos`, context);
  if (!response.ok) throw new Error('Unable to load the photos of this appeal.');
  return z.object({ photos: z.array(openedPhoto) }).parse(await response.json()).photos;
}

const refusal = z.object({ error: z.string().optional(), message: z.string().optional() }).catch({});
/** The server said no and changed nothing: the queue shows these words and stays (reportQueue.tsx keeps it for a 409). Anything else is a decision nobody can be sure of. */
async function declined(response: { status: number; json: () => Promise<unknown> }): Promise<Error> {
  const { error, message } = refusal.parse(await response.json().catch(() => ({})));
  if (![400, 403, 404, 409, 422].includes(response.status)) return new Error('The decision could not be confirmed.');
  return new ModerationReviewError(error === 'invalid_state_transition' ? 'Somebody has changed this appeal in the meantime. Reload the list.'
    : response.status === 403 && !error?.startsWith('own_') ? 'Your account may not decide appeals.' : message ?? 'The appeal was not changed.', 409);
}

export const MOST_NOTE = 2000; // UpdateAppealSchema on the server
const decided = z.object({ state: z.enum(APPEAL_STATES), notified: z.boolean().optional(), restored: z.boolean().optional(), restorationRequired: z.string().optional() });
export type AppealDecision = 'under_review' | 'approved' | 'denied';

/** PATCH /api/appeals/:id. The person reads the note. `restored: false`: the appeal is upheld and what was taken away is not back yet. */
export async function decideAppeal(id: string, state: AppealDecision, note: string, context: OwnedApiContext = {}): Promise<z.infer<typeof decided>> {
  if (note.length > MOST_NOTE) throw new ModerationReviewError(`The note is too long. ${MOST_NOTE} characters are the most.`, 400);
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(id)}`, { ...context, method: 'PATCH', body: { state, ...(note ? { resolutionNote: note } : {}) }, timeoutMs: 30_000 });
  if (!response.ok) throw await declined(response);
  const receipt = decided.extend({ id: z.literal(id), state: z.literal(state) }).safeParse(await response.json().catch(() => null));
  if (!receipt.success) throw new Error('The receipt of the decision did not match.');
  return receipt.data;
}

const owed = z.object({ appealId: z.string().min(1), targetType: z.string(), appellant, about, closed: z.string().nullish(), approvedAt: z.string().nullable(), reason: z.string(), retry: z.object({ path: z.string() }).nullable() })
  .transform(({ appealId, retry, ...rest }) => ({ ...rest, id: appealId, status: 'owed', retry: retry !== null }));
export type OwedRestoration = z.infer<typeof owed>;
const OWED_PAGE = 200, OWED_PAGES = 10;

/** What upheld appeals still owe: the server looks through the approved ones page by page and names those. All of them, or an error. */
export async function fetchOwedRestorations(_page: unknown, context: OwnedApiContext = {}): Promise<{ reports: OwedRestoration[]; total: number }> {
  const reports: OwedRestoration[] = [];
  for (let page = 1; page <= OWED_PAGES; page++) {
    const response = await fetchOwnedApi(`/api/appeals/restorations/pending?page=${page}&limit=${OWED_PAGE}`, context);
    if (!response.ok) throw new Error('What is still to be restored could not be loaded. Try again.');
    const read = z.object({ pending: z.array(owed), scanned: z.number().int().nonnegative() }).safeParse(await response.json().catch(() => null));
    if (!read.success) throw new Error('The list was incomplete. Try again.');
    reports.push(...read.data.pending);
    if (read.data.scanned < OWED_PAGE) return { reports, total: reports.length };
  }
  throw new Error('There are too many approved appeals to look through here.');
}

/** POST /api/appeals/:id/restoration/retry. Every check runs again on the server, and the person is told when it worked. */
export async function retryRestoration(id: string, context: OwnedApiContext = {}): Promise<void> {
  const response = await fetchOwnedApi(`/api/appeals/${encodeURIComponent(id)}/restoration/retry`, { ...context, method: 'POST', timeoutMs: 30_000 });
  if (!response.ok) throw await declined(response);
  const receipt = z.object({ id: z.literal(id), restored: z.boolean(), restorationRequired: z.string().optional() }).safeParse(await response.json().catch(() => null));
  if (!receipt.success) throw new Error('The receipt did not match.');
  if (!receipt.data.restored) throw new ModerationReviewError(`Still not restored. ${receipt.data.restorationRequired ?? ''}`.trim(), 409);
}
