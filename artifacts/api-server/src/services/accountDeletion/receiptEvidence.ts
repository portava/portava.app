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
 * follows it and needs no schema change. It holds no identifier, path or vendor
 * reference. A later attempt keeps every caveat but one: the vendor journal still
 * names each unanswered reference, so that step fails and is stamped again. */
import type { DeletionStepResult } from './AccountDeletionService.js';

export const RECEIPT_CAVEATS = ['earlier-counts-unknown', 'generated-copy-unconfirmed', 'identity-copy-unconfirmed', 'identity-requests-unrecorded', 'storage-unconfirmed'] as const;
export type ReceiptCaveat = typeof RECEIPT_CAVEATS[number];

const CAVEAT_WARNINGS: Record<ReceiptCaveat, string> = {
  'earlier-counts-unknown': 'Removals made by an earlier attempt are unknown; the receipt totals cover recorded attempts only', 'generated-copy-unconfirmed': 'An earlier attempt removed the record of an AI draft, and the AI provider had never confirmed that it deleted its copy',
  'identity-copy-unconfirmed': 'An earlier attempt could not confirm that the identity provider removed its copy',
  'identity-requests-unrecorded': 'An earlier attempt may have asked the identity provider to remove its copy and kept no record of it',
  'storage-unconfirmed': 'An earlier attempt could not confirm that every stored object was removed, and no row names them any more',
};

/** The one version that commits each count with its removal, or with the failed
 * attempt, but could not record a caveat. Earlier ones lost counts on failure. */
const COUNTING_WITHOUT_CAVEATS = '2026-12-18.2';
const CAVEATS_SINCE = [2026, 12, 18, 3] as const;
/** From this one on, a deletion finishes past a silent identity vendor only once
 * the vendor's reference is in identity_copies_unconfirmed. Earlier ones lost it. */
const REFERENCES_KEPT_SINCE = [2026, 12, 18, 6] as const;

export interface ReceiptStamp { version: string | null; caveats: ReceiptCaveat[]; recordsCaveats: boolean; keepsReferences: boolean }

/** An unreadable or unrecognised stamp vouches for nothing. A caveat it does name
 * still stands: a newer worker may have written another beside it. */
export function readReceiptStamp(stamp: unknown): ReceiptStamp {
  const [version, ...suffixes] = typeof stamp === 'string' ? stamp.split('+') : [];
  const parts = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/.exec(version ?? '')?.slice(1).map(Number);
  const named = suffixes.flatMap(suffix => suffix.split('.')), caveats = RECEIPT_CAVEATS.filter(name => named.includes(name));
  if (!version || !parts || suffixes.length > 1 || named.length !== caveats.length) return { version: version || null, caveats, recordsCaveats: false, keepsReferences: false };
  const from = (since: readonly number[]) => (parts.map((part, index) => part - since[index]!).find(difference => difference !== 0) ?? 0) >= 0;
  return { version, caveats, recordsCaveats: from(CAVEATS_SINCE), keepsReferences: from(REFERENCES_KEPT_SINCE) };
}

export interface AttemptEvidence { worker_version?: unknown; retry_count?: unknown; recovery_verified?: unknown; deleted_counts?: unknown }

/** Whether every earlier attempt on this request left its counts on the receipt.
 * Anything short of proof is `unknown`; nothing here infers a number.
 * `lastFailure`: the stamp is known to be the last failed attempt's, as it is on a
 * failed request and just after a claim. A running or finished attempt may have
 * written over the stamp of one that was never counted. */
export function earlierCounts(row: AttemptEvidence | null | undefined, lastFailure = true): 'recorded' | 'unknown' {
  if (!row) return 'unknown';
  const retries = Number(row.retry_count ?? 0), stamp = readReceiptStamp(row.worker_version);
  if (stamp.caveats.includes('earlier-counts-unknown')) return 'unknown';
  if (stamp.recordsCaveats) return 'recorded';
  // A request from before 4040 may have been partly erased while still pending.
  if (row.recovery_verified === false || !Number.isInteger(retries)) return 'unknown';
  if (!row.worker_version) return retries > 0 ? 'unknown' : 'recorded';
  // One failed attempt is the attempt that wrote the stamp. With more, an earlier
  // one may have been uncounted and its warning was never stored.
  return row.worker_version === COUNTING_WITHOUT_CAVEATS && retries <= (lastFailure ? 1 : 0) ? 'recorded' : 'unknown';
}

/** Whether an attempt that could not record a caveat may have left one behind.
 * Stored objects and vendor references lose the rows that name them only after
 * the posts step, which stores its count even at zero. So a trusted receipt
 * without that count stopped while every one of them was still named. */
export function outcomesNotRecorded(row: AttemptEvidence, lastFailure = true): boolean {
  return !readReceiptStamp(row.worker_version).recordsCaveats
    && (earlierCounts(row, lastFailure) === 'unknown' || (row.deleted_counts as Record<string, unknown> | null | undefined)?.posts !== undefined);
}

/** The caveats an attempt starts with, read just after its claim. Order is fixed
 * so a stamp is comparable. This attempt is about to overwrite the stamp, so one
 * it could not read is assumed to have carried every caveat. */
export function inheritedCaveats(row: AttemptEvidence | null | undefined): ReceiptCaveat[] {
  if (!row) return [...RECEIPT_CAVEATS];
  const known = new Set(readReceiptStamp(row.worker_version).caveats);
  known.delete('identity-copy-unconfirmed');
  if (earlierCounts(row) === 'unknown') known.add('earlier-counts-unknown');
  if (outcomesNotRecorded(row)) known.add('storage-unconfirmed').add('identity-requests-unrecorded');
  return RECEIPT_CAVEATS.filter(name => known.has(name));
}
export const caveatWarnings = (caveats: readonly ReceiptCaveat[]): string[] => caveats.map(name => CAVEAT_WARNINGS[name]);

/** A failed removal, or a path read that failed or stopped short: the rows that
 * name those objects are deleted later in the same attempt. */
const STORAGE_STEP = /^(delete_storage:.*|collect_.*_paths)$/, STORAGE_WARNING = /objects may remain in storage/;
/** The stamp for a receipt written now: what was inherited, plus whatever this
 * attempt has already left unconfirmed. An attempt that could not name or record what
 * may be left stops there and keeps the rows, so its retry still finds each object. */
export function receiptStamp(version: string, inherited: readonly ReceiptCaveat[], outcome: { steps: readonly DeletionStepResult[]; warnings: readonly string[] }): string {
  const caveats = new Set<ReceiptCaveat>(inherited), failed = outcome.steps.filter(({ ok }) => !ok).map(({ step }) => step);
  const stillNamed = failed.includes('record_storage_outcome') || failed.includes('confirm_file_names');
  if (!stillNamed && (failed.some(step => STORAGE_STEP.test(step)) || outcome.warnings.some(text => STORAGE_WARNING.test(text)))) caveats.add('storage-unconfirmed');
  if (failed.includes('request_provider_verification_deletion')) caveats.add('identity-copy-unconfirmed'); if (outcome.warnings.includes(GENERATED_COPY_LEFT)) caveats.add('generated-copy-unconfirmed');
  const ordered = RECEIPT_CAVEATS.filter(name => caveats.has(name));
  return ordered.length > 0 ? `${version}+${ordered.join('.')}` : version;
}

/** What an attempt warns of when the row of a draft goes and the AI provider never confirmed
 * that its copy is gone (generatedMedia.ts). These words set the mark. A stamp without it is
 * no gap: no worker from before the mark removed a draft. */
export const GENERATED_COPY_LEFT = 'The AI provider did not confirm that it deleted its copy of an AI draft of this person, and the record that led to it goes. It was told with the request to delete by itself three hours after the draft was finished, and a day has passed since then';
