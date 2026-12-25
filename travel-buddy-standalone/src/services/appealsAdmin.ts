/** The appeals, for administrators: GET /api/appeals and GET /api/appeals/:id/evidence (routes/appeals.ts on the server). */
import { z } from 'zod';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { openedPhoto, type ReportPhoto } from './reportsAdmin.ts';

export const APPEAL_STATES = ['submitted', 'under_review', 'approved', 'denied'] as const;
export type AppealFilter = (typeof APPEAL_STATES)[number] | 'all';

/** lib/appealEvidence.ts on the server. One that is not understood is never opened, and does not take the queue away. */
const evidence = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('link'), url: z.string().regex(/^https?:\/\/[^\s/?#]\S*$/i), host: z.string().min(1) }),
  z.object({ kind: z.literal('photo') }),
  z.object({ kind: z.literal('unusable') }),
]).catch({ kind: 'unusable' });
const queued = z.object({
  id: z.string().min(1), targetType: z.string(), targetId: z.string(), reason: z.string(), state: z.enum(APPEAL_STATES),
  appellant: z.object({ handle: z.string().nullable(), displayName: z.string().nullable() }),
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
