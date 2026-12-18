/** What a deletion receipt can and cannot vouch for.
 *
 * Counts on user_deletion_requests are written beside the version of the worker
 * that recorded them. Some facts about an attempt outlive it: an earlier attempt
 * was never counted, stored objects could not be confirmed removed, or an
 * identity vendor never confirmed its copy was gone. Before 2026-12-18.3 those
 * facts were only warnings on one HTTP reply, so the next attempt could finish
 * with a receipt that looked complete.
 *
 * They are now carried in the version stamp itself, as `<version>+<caveat>.<caveat>`.
 * Every receipt owner (4370, 4376, 4378, 4043) already writes that text in the
 * same transaction as the counts, so a caveat commits with the first removal that
 * follows it and needs no schema change. A caveat is never dropped by a later
 * attempt, and it holds no identifier, path or vendor reference. */
import type { DeletionStepResult } from './AccountDeletionService.js';

export const RECEIPT_CAVEATS = ['earlier-counts-unknown', 'identity-copy-unconfirmed', 'storage-unconfirmed'] as const;
export type ReceiptCaveat = typeof RECEIPT_CAVEATS[number];

const CAVEAT_WARNINGS: Record<ReceiptCaveat, string> = {
  'earlier-counts-unknown': 'Removals made by an earlier attempt are unknown; the receipt totals cover recorded attempts only',
  'identity-copy-unconfirmed': 'An earlier attempt could not confirm that the identity provider removed its copy',
  'storage-unconfirmed': 'An earlier attempt could not confirm that every stored object was removed, and no row names them any more',
};

/** Versions that commit each count with its removal, or with the failed attempt,
 * but could not record a caveat. 2026-12-17.1 was also used by the retired 4366
 * line; that line never wrote `failed`, so its rows are never claimed again. */
const COUNTING_WITHOUT_CAVEATS = new Set(['2026-12-17.1', '2026-12-17.2', '2026-12-18.1', '2026-12-18.2']);
const CAVEATS_SINCE = [2026, 12, 18, 3] as const;

export interface ReceiptStamp { version: string | null; caveats: ReceiptCaveat[]; recordsCaveats: boolean }

/** An unreadable or unrecognised stamp vouches for nothing. */
export function readReceiptStamp(stamp: unknown): ReceiptStamp {
  const [version, suffix, ...rest] = typeof stamp === 'string' ? stamp.split('+') : [];
  const parts = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/.exec(version ?? '')?.slice(1).map(Number);
  const caveats = (suffix ?? '').split('.').filter(Boolean);
  if (!version || !parts || rest.length > 0 || caveats.some(name => !RECEIPT_CAVEATS.includes(name as ReceiptCaveat))) {
    return { version: version || null, caveats: [], recordsCaveats: false };
  }
  const order = parts.map((part, index) => part - CAVEATS_SINCE[index]!).find(difference => difference !== 0) ?? 0;
  return { version, caveats: caveats as ReceiptCaveat[], recordsCaveats: order >= 0 };
}

/** Whether every earlier attempt on this request left its counts on the receipt.
 * Anything short of proof is `unknown`; nothing here infers a number. */
export function earlierCounts(row: { worker_version?: unknown; retry_count?: unknown; recovery_verified?: unknown } | null | undefined): 'recorded' | 'unknown' {
  if (!row) return 'unknown';
  const retries = Number(row.retry_count ?? 0), stamp = readReceiptStamp(row.worker_version);
  if (stamp.recordsCaveats) return stamp.caveats.includes('earlier-counts-unknown') ? 'unknown' : 'recorded';
  // A request from before 4040 may have been partly erased while still pending.
  if (row.recovery_verified === false || !Number.isInteger(retries)) return 'unknown';
  if (!row.worker_version) return retries > 0 ? 'unknown' : 'recorded';
  // One failed attempt is the attempt that wrote the stamp. With more, an earlier
  // one may have been uncounted and its warning was never stored.
  return COUNTING_WITHOUT_CAVEATS.has(stamp.version ?? '') && retries <= 1 ? 'recorded' : 'unknown';
}

/** The caveats an attempt starts with. Order is fixed so a stamp is comparable.
 * This attempt is about to overwrite the stamp, so one it could not read is
 * assumed to have carried every caveat. */
export function inheritedCaveats(row: Parameters<typeof earlierCounts>[0]): ReceiptCaveat[] {
  if (!row) return [...RECEIPT_CAVEATS];
  const known = new Set(readReceiptStamp(row.worker_version).caveats);
  if (earlierCounts(row) === 'unknown') known.add('earlier-counts-unknown');
  return RECEIPT_CAVEATS.filter(name => known.has(name));
}
export const caveatWarnings = (caveats: readonly ReceiptCaveat[]): string[] => caveats.map(name => CAVEAT_WARNINGS[name]);

/** A failed removal, or a path read that failed or stopped short: the rows that
 * name those objects are deleted later in the same attempt. */
const STORAGE_STEP = /^(delete_storage:.*|collect_.*_paths)$/, STORAGE_WARNING = /objects may remain in storage/;
/** The stamp for a receipt written now: what was inherited, plus whatever this
 * attempt has already left unconfirmed. */
export function receiptStamp(version: string, inherited: readonly ReceiptCaveat[], outcome: { steps: readonly DeletionStepResult[]; warnings: readonly string[] }): string {
  const caveats = new Set<ReceiptCaveat>(inherited), failed = outcome.steps.filter(({ ok }) => !ok).map(({ step }) => step);
  if (failed.some(step => STORAGE_STEP.test(step)) || outcome.warnings.some(text => STORAGE_WARNING.test(text))) caveats.add('storage-unconfirmed');
  if (failed.includes('request_provider_verification_deletion')) caveats.add('identity-copy-unconfirmed');
  const ordered = RECEIPT_CAVEATS.filter(name => caveats.has(name));
  return ordered.length > 0 ? `${version}+${ordered.join('.')}` : version;
}
