/** Finished deletions that could not vouch for everything, and closing one.
 * The server keeps each in the list until an administrator closes it. */
import { adminGet, adminPost, type AdminApiResult } from './adminApi.ts';
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';

type Session = { owner: MessagingOwnerRequest; isCurrent: () => boolean };
export interface DeletionReceipt {
  id: string; generation: string; completedAt: string; marks: string[]; fileCount: number; files: { bucket: string; path: string }[];
}

const MARKS: Record<string, string> = {
  'storage-unconfirmed': 'Stored files: not all were confirmed removed',
  'identity-copy-unconfirmed': 'Identity provider: it never confirmed that it erased its copy',
  'identity-requests-unrecorded': 'Identity provider: an earlier attempt may have asked and kept no record',
  'earlier-counts-unknown': 'Totals: an earlier attempt was not counted', 'generated-copy-unconfirmed': 'AI provider: it never confirmed that it deleted its copy of a draft',
  'outcomes-not-recorded': 'An older version ran and did not record what it left open',
};
/** A mark this build does not know is still shown. */
export const markText = (mark: string): string => Object.prototype.hasOwnProperty.call(MARKS, mark) ? MARKS[mark] : mark.replace(/[_-]/g, ' ');

const uuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string' && !!item);
function readable(row: DeletionReceipt): boolean {
  return uuid(row?.id) && uuid(row.generation) && typeof row.completedAt === 'string' && Number.isFinite(Date.parse(row.completedAt))
    && texts(row.marks) && row.marks.length > 0 && Number.isSafeInteger(row.fileCount) && Array.isArray(row.files) && row.files.length <= row.fileCount
    && row.files.every(file => typeof file?.bucket === 'string' && typeof file.path === 'string');
}

/** `more`: the server holds back others until some of these are closed. */
export async function listDeletionReceipts(session: Session): Promise<AdminApiResult<{ rows: DeletionReceipt[]; more: boolean }>> {
  const result = await adminGet<{ receipts?: DeletionReceipt[]; more?: boolean }>('/api/admin/deletion-receipts', { session });
  if (!result.ok) return result;
  const rows = result.data?.receipts, more = result.data?.more;
  if (typeof more !== 'boolean' || !Array.isArray(rows) || !rows.every(readable) || new Set(rows.map(row => row.id)).size !== rows.length) return { ok: false, error: 'The list could not be verified.' };
  return { ok: true, data: { rows, more } };
}

export async function closeDeletionReceipt(receipt: DeletionReceipt, reason: string, session: Session): Promise<AdminApiResult<{ closed: true }>> {
  const result = await adminPost<{ ok: boolean; closed: boolean; deletionRequestId: string; generation: string }>(
    `/api/admin/deletion-receipts/${encodeURIComponent(receipt.id)}/close`, { generation: receipt.generation, reason, files: receipt.files.length }, { session });
  if (!result.ok) return result;
  const reply = result.data;
  if (reply?.ok !== true || reply.closed !== true || reply.deletionRequestId !== receipt.id || reply.generation !== receipt.generation) {
    return { ok: false, uncertain: true, error: 'The answer did not match this deletion. Refresh the list.' };
  }
  return { ok: true, data: { closed: true } };
}
