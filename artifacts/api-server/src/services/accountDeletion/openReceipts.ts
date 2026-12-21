/** Finished deletions that could not vouch for everything.
 *
 * Such a receipt carries a mark (receiptEvidence.ts). It stays in a list for
 * administrators until somebody has looked and closes it with a reason. Closing
 * proves nothing about a file or a copy, so the mark stays on the receipt. The
 * names of files in doubt are kept for that time and go when it is closed. */
import { readReceiptStamp } from './receiptEvidence.js';

/** What a finished receipt could not vouch for. An empty list is a clean receipt.
 * Null: it could not be read, so nobody may call the deletion verified. */
export async function receiptMarks(sc: any, requestId: string): Promise<string[] | null> {
  try {
    const { data, error } = await sc.from('user_deletion_requests').select('status, worker_version').eq('deletion_request_id', requestId).maybeSingle();
    return error || data?.status !== 'completed' ? null : marksOf(data.worker_version);
  } catch { return null; }
}
/** A stamp that this version cannot read in full vouches for nothing. */
const marksOf = (stamp: unknown): string[] => {
  const { caveats, recordsCaveats } = readReceiptStamp(stamp);
  return recordsCaveats ? caveats : [...caveats, 'outcomes-not-recorded'];
};

export interface OpenReceipt { id: string; generation: string; completedAt: string; marks: string[]; fileCount: number; files: Array<{ bucket: string; path: string }> }
/** The oldest first. The first hundred file names of each. */
export async function openReceipts(sc: any, limit: number): Promise<OpenReceipt[] | null> {
  try {
    const { data, error } = await sc.rpc('open_account_deletion_receipts', { p_limit: limit });
    if (error || !Array.isArray(data)) return null;
    return data.map((row: any) => ({ id: row.deletion_request_id, generation: row.generation, completedAt: row.completed_at,
      marks: marksOf(row.worker_version), fileCount: row.file_count, files: row.files.map(({ bucket, path }: any) => ({ bucket, path })) }));
  } catch { return null; }
}

const CLOSE_REFUSALS: Readonly<Record<string, string>> = {
  admin_reconciliation_required: 'Closing needs an active administrator and a reason.',
  deletion_changed: 'That request has changed. Refresh the list.',
  deletion_not_finished: 'That deletion is not finished, so there is nothing to close.',
};
export async function closeReceipt(sc: any, requestId: string, by: { actorId: string; generation: string; reason: string }): Promise<{ kind: 'closed'; alreadyClosed: boolean } | { kind: 'refused'; message: string } | { kind: 'unavailable' }> {
  try {
    const { data, error } = await sc.rpc('close_account_deletion_receipt', { p_actor: by.actorId, p_request: requestId, p_generation: by.generation, p_reason: by.reason });
    if (!error && data?.ok === true && typeof data.alreadyClosed === 'boolean') return { kind: 'closed', alreadyClosed: data.alreadyClosed };
    if (!error && data?.ok === false && Object.hasOwn(CLOSE_REFUSALS, data.error)) return { kind: 'refused', message: CLOSE_REFUSALS[data.error]! };
    return { kind: 'unavailable' };
  } catch { return { kind: 'unavailable' }; } // the reply is missing
}
