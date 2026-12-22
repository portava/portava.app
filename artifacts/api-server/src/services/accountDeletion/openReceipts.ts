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
const NAMES = 500;
/** The database puts the first hundred names beside a receipt. Closing deletes them
 * all, so the rest is read here: nobody closes over a name that was not shown. */
async function everyName(sc: any, row: any): Promise<OpenReceipt['files']> {
  const files: OpenReceipt['files'] = row.files.map(({ bucket, path }: any) => ({ bucket, path }));
  while (files.length < row.file_count) {
    const { data, error } = await sc.from('account_deletion_files_unconfirmed').select('bucket, path').eq('deletion_request_id', row.deletion_request_id)
      .order('bucket', { ascending: true }).order('path', { ascending: true }).range(files.length, files.length + NAMES - 1);
    if (error || !Array.isArray(data) || data.length === 0) throw new Error('names of files in doubt');
    for (const { bucket, path } of data) files.push({ bucket, path });
  }
  return files;
}

/** A kept name says that a file is in doubt, even where the stamp does not. */
const marksWith = (stamp: unknown, files: number) => { const marks = marksOf(stamp); return marks.length === 0 && files > 0 ? ['storage-unconfirmed'] : marks; };

/** The oldest first, at most `limit` (199). `more`: others are waiting behind them. */
export async function openReceipts(sc: any, limit: number): Promise<{ receipts: OpenReceipt[]; more: boolean } | null> {
  try {
    const { data, error } = await sc.rpc('open_account_deletion_receipts', { p_limit: limit + 1 });
    if (error || !Array.isArray(data)) return null;
    const receipts: OpenReceipt[] = [];
    for (const row of data.slice(0, limit)) receipts.push({ id: row.deletion_request_id, generation: row.generation, completedAt: row.completed_at,
      marks: marksWith(row.worker_version, row.file_count), fileCount: row.file_count, files: await everyName(sc, row) });
    return { receipts, more: data.length > limit };
  } catch { return null; }
}

const CLOSE_REFUSALS: Readonly<Record<string, string>> = {
  admin_reconciliation_required: 'Closing needs an active administrator and a reason.',
  deletion_changed: 'That request has changed. Refresh the list.',
  deletion_not_finished: 'That deletion is not finished, so there is nothing to close.',
};
const UNSEEN = 'More file names are kept than were shown. Refresh the list, and look at all of them first.';
/** `files`: how many names the administrator was shown. A finished deletion gets no new
 * ones, so a larger number in the database means that some were never on the screen.
 * `unavailable`: nothing was asked for. `unconfirmed`: it may be closed. */
export async function closeReceipt(sc: any, requestId: string, by: { actorId: string; generation: string; reason: string; files: number }): Promise<{ kind: 'closed'; alreadyClosed: boolean } | { kind: 'refused'; message: string } | { kind: 'unavailable' } | { kind: 'unconfirmed' }> {
  let sent = false;
  try {
    const kept = await sc.from('account_deletion_files_unconfirmed').select('path', { count: 'exact', head: true }).eq('deletion_request_id', requestId);
    if (kept.error || typeof kept.count !== 'number') return { kind: 'unavailable' };
    if (kept.count > by.files) return { kind: 'refused', message: UNSEEN };
    sent = true;
    const { data, error } = await sc.rpc('close_account_deletion_receipt', { p_actor: by.actorId, p_request: requestId, p_generation: by.generation, p_reason: by.reason });
    if (!error && data?.ok === true && typeof data.alreadyClosed === 'boolean') return { kind: 'closed', alreadyClosed: data.alreadyClosed };
    if (!error && data?.ok === false && Object.hasOwn(CLOSE_REFUSALS, data.error)) return { kind: 'refused', message: CLOSE_REFUSALS[data.error]! };
    return { kind: 'unconfirmed' };
  } catch { return { kind: sent ? 'unconfirmed' : 'unavailable' }; }
}
