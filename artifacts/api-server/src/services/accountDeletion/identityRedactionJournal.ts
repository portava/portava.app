/** A durable record of each request sent to an identity vendor to erase its copy.
 *
 * The request cannot be undone, and none of the three vendors' replies to a
 * second one has been verified. So it follows the rule canonical media removal
 * already uses: record the intent, send once, record the answer.
 *
 *   dispatched      the request may have been sent. With no answer recorded it is
 *                   never sent again, because a worker that stopped just before
 *                   sending and one that lost the reply leave the same evidence.
 *   accepted        the vendor named this copy and said that it is being erased.
 *                   That is not proof that it is gone: Stripe answers while the
 *                   erasure is still being processed, and Persona documents that
 *                   related records follow later. Nothing here looks again.
 *   not_performed   there is proof nothing was erased: the request never left, or
 *                   the vendor refused it. Only this state allows another send,
 *                   and only until `refusalsEnded` says that it is over.
 *
 * Two callers share it, so neither repeats what the other sent: the permanent
 * deletion of an account, and the 90-day clean-up of failed checks (retention.ts).
 * Rows are append-only. The primary key is the vendor reference, the send number
 * and the phase, so two workers cannot both hold the right to send. The opaque
 * vendor reference is kept in the row: without it nobody can ask the vendor about
 * the outcome. The row goes with the profile when the Auth identity is deleted.
 * Before that, settleVendorCopies keeps each reference that ended without a
 * confirmation, and leaves the person out. */
import { randomUUID } from 'node:crypto';
import { isPaymentsLiveModeRefusal } from '../../lib/paymentsMode.js';

/** A vendor copy may remain, so the identity deletion was withheld. */
export const IDENTITY_COPY_UNSETTLED = 'identity_copy_unsettled';
/** `mode` is the kind of key the copy was made with, where that was recorded. */
export interface RedactionTarget { provider: string; reference: string; mode?: string | null }
type Phase = 'dispatched' | 'accepted' | 'not_performed';
interface Entry { provider: string; reference: string; provider_mode: string | null; sequence: number; phase: Phase; reason: string | null }
export interface Refusal { reason: string; at: string }
export interface RedactionState { provider: string; reference: string; mode: string | null; sequence: number; state: Phase; at: string; refusals: Refusal[] }

export interface IdentityRedactionJournal {
  /** References an earlier caller recorded and never saw accepted. Their
   * identity_verifications row may already be gone. */
  outstanding(): Promise<RedactionTarget[]>;
  /** Send at most once. Resolves only when the vendor is known to have accepted. */
  once(target: RedactionTarget, send: () => Promise<void>): Promise<void>;
  /** Every reference on record, read again now. An answer this attempt heard
   * counts even where it could not be stored. `ended`: refused often enough. */
  standing(): Promise<Array<{ provider: string; reference: string; state: Phase; ended: boolean }>>;
  /** Answers this attempt heard and still cannot store, after one more try. A
   * later attempt reads each as silence, so this one has to name them. */
  unstored(): Promise<Array<{ provider: string; reference: string; answer: 'accepted' | 'not_performed' }>>;
}

export class RedactionUnresolved extends Error { override name = 'RedactionUnresolved'; }
/** Nothing was sent and nothing durable names the reference. Its row must stay,
 * so the deletion stops here and a retry is safe. */
export const keepReferences = <T extends Error>(error: T): T & { keepReferences: true } => Object.assign(error, { keepReferences: true as const });

/** Proof that the vendor erased nothing. A timeout, a lost connection, a 5xx and
 * an unreadable 2xx are all silent about that, and so are 408 and 409. */
export const provesNotPerformed = (error: unknown): boolean => refusalReason(error) !== null;

/** Why nothing was erased, in one word that names no person and no reference, or
 * null when that is not proved. `http_404` is the vendor's own answer. */
export function refusalReason(error: unknown): string | null {
  const { notSent, reason, httpStatus } = (error ?? {}) as { notSent?: unknown; reason?: unknown; httpStatus?: unknown };
  if (notSent === true || isPaymentsLiveModeRefusal(error)) return typeof reason === 'string' && /^[a-z][a-z_]{2,39}$/.test(reason) ? reason : 'not_sent';
  return typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 409 ? `http_${httpStatus}` : null;
}

/** The owner ruled that a deletion finishes even if the provider never confirms,
 * and a refusal is no confirmation. So a refusal ends as silence does, after a few
 * tries. What our side can put right, a wrong key or a limit or a request that
 * never left, also needs some days between the first try and the last, so that a
 * bad hour does not end it. `http_404` is no proof that a copy is gone. */
export const REFUSALS_TO_END = 3, DAYS_TO_CORRECT = 3;
const DAY = 24 * 60 * 60 * 1000;
export const canBeCorrected = (reason: string): boolean => !reason.startsWith('http_') || ['http_401', 'http_403', 'http_429'].includes(reason);
export function refusalsEnded(refusals: readonly Refusal[]): boolean {
  if (refusals.filter(({ reason }) => !canBeCorrected(reason)).length >= REFUSALS_TO_END) return true;
  return refusals.length >= REFUSALS_TO_END && Date.parse(refusals.at(-1)!.at) - Date.parse(refusals[0]!.at) >= DAYS_TO_CORRECT * DAY;
}

type StoredRow = Record<keyof Entry | 'created_at', any>;
function parseEntry(row: StoredRow | null): Omit<Entry, 'provider_mode'> & { at: string; mode: string | null } {
  const { provider, reference, sequence, phase, reason, created_at: at, provider_mode: mode } = row ?? {} as StoredRow;
  if (typeof provider !== 'string' || typeof reference !== 'string' || !reference || !Number.isSafeInteger(sequence) || sequence < 1
    || !['dispatched', 'accepted', 'not_performed'].includes(phase) || (phase === 'not_performed') !== (typeof reason === 'string')
    || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) throw new Error('Identity redaction record is unreadable');
  return { provider, reference, sequence, phase, reason: reason ?? null, at, mode: mode ?? null };
}

/** The last word on each reference. An answer outranks the dispatch it answers. */
export function redactionStates(rows: ReadonlyArray<StoredRow>): RedactionState[] {
  // Rows arrive in key order. Reconstruct dispatch before answer for each
  // attempt. A later attempt requires proof that the earlier send did nothing.
  const latest = new Map<string, RedactionState>();
  const ordered = rows.map(parseEntry).sort((a, b) =>
    a.sequence - b.sequence || Number(b.phase === 'dispatched') - Number(a.phase === 'dispatched'));
  for (const { phase, reason, ...entry } of ordered) {
    const key = JSON.stringify([entry.provider, entry.reference]);
    const held = latest.get(key);
    const valid = phase === 'dispatched'
      ? (!held ? entry.sequence === 1 : held.state === 'not_performed' && entry.sequence === held.sequence + 1)
      : held?.state === 'dispatched' && held.sequence === entry.sequence;
    if (!valid) throw new Error('Identity redaction history is unreadable');
    const refusals = held?.refusals ?? [];
    latest.set(key, { ...entry, mode: entry.mode ?? held?.mode ?? null, state: phase, refusals: reason === null ? refusals : [...refusals, { reason, at: entry.at }] });
  }
  return [...latest.values()];
}

export async function readRedactionRows(sc: any, userId: string): Promise<StoredRow[]> {
  const { data, error } = await sc.from('identity_redaction_requests').select('provider, reference, sequence, phase, reason, provider_mode, created_at')
    .eq('user_id', userId).order('created_at', { ascending: true }).limit(1000);
  if (error || !Array.isArray(data) || data.length >= 1000) throw new Error('Identity redaction records could not be read');
  return data;
}

/** `earlierUnrecorded`: an earlier attempt may have asked and kept no record. A
 * reference with no row may then have been sent already, so it is recorded as
 * exactly that and left for a person. */
export function identityRedactionJournal(sc: any, userId: string, earlierUnrecorded = false): IdentityRedactionJournal {
  let loaded: Promise<ReturnType<typeof redactionStates>> | undefined;
  const states = () => loaded ??= readRedactionRows(sc, userId).then(redactionStates).catch(error => { throw keepReferences(error); });
  const accepted: RedactionTarget[] = [], same = (a: RedactionTarget, b: RedactionTarget) => a.provider === b.provider && a.reference === b.reference;

  /** True only when this call's own row is known to be stored. */
  async function append(entry: Entry, nonce: string = randomUUID()): Promise<boolean> {
    const { error } = await sc.from('identity_redaction_requests').insert({ provider: entry.provider, reference: entry.reference, provider_mode: entry.provider_mode, sequence: entry.sequence, phase: entry.phase, reason: entry.reason, user_id: userId, nonce });
    if (!error) return true;
    // The insert may have committed and lost its reply. Only our own nonce proves it.
    const stored = await sc.from('identity_redaction_requests').select('nonce').eq('provider', entry.provider).eq('reference', entry.reference)
      .eq('sequence', entry.sequence).eq('phase', entry.phase).maybeSingle();
    return !stored.error && stored.data?.nonce === nonce;
  }
  /** An answer that is not stored reads as silence, which is never asked about
   * again. So a failed write is tried again here, before the identity deletion and
   * when the attempt ends, always as the same row. */
  const waiting: Array<{ entry: Entry; nonce: string }> = [];
  async function storeWaiting(): Promise<void> {
    for (const answer of [...waiting]) {
      if (await append(answer.entry, answer.nonce).catch(() => false)) waiting.splice(waiting.indexOf(answer), 1);
    }
  }
  async function appendAnswer(entry: Entry): Promise<void> {
    waiting.push({ entry, nonce: randomUUID() });
    for (const pause of [0, 100, 400]) {
      if (pause) await new Promise(resolve => setTimeout(resolve, pause));
      await storeWaiting(); if (waiting.length === 0) return;
    }
  }

  return {
    async outstanding() {
      return (await states()).filter(({ state }) => state !== 'accepted').map(({ provider, reference, mode }) => ({ provider, reference, mode }));
    },
    async once(target, send) {
      const known = (await states()).find(entry => entry.provider === target.provider && entry.reference === target.reference);
      if (known?.state === 'accepted') return;
      if (known?.state === 'dispatched') throw new RedactionUnresolved('already sent once with no recorded answer; not sent again');
      if (known && refusalsEnded(known.refusals)) throw new RedactionUnresolved(`refused ${known.refusals.length} times (${known.refusals.at(-1)!.reason}); not sent again`);
      const entry = { provider: target.provider, reference: target.reference, provider_mode: target.mode ?? known?.mode ?? null, sequence: (known?.sequence ?? 0) + 1, reason: null }, dispatch = { ...entry, phase: 'dispatched' as const }, nonce = randomUUID();
      // Finding our own nonce in the row proves that this worker holds the right to send.
      if (!await append(dispatch, nonce) && !await append(dispatch, nonce)) throw keepReferences(new RedactionUnresolved('not sent: the dispatch could not be recorded, or another worker holds it'));
      if (!known && earlierUnrecorded) throw new RedactionUnresolved('not sent: an earlier attempt may have asked already and kept no record');
      try { await send(); }
      catch (error) {
        const reason = refusalReason(error);
        if (reason) await appendAnswer({ ...entry, phase: 'not_performed', reason });
        throw error;
      }
      accepted.push(target);
      // If this fails the reference reads as unanswered to a later attempt, which
      // is safe: it is reported as unknown and never sent again.
      await appendAnswer({ ...entry, phase: 'accepted' });
    },
    async standing() {
      await storeWaiting();
      const rows = redactionStates(await readRedactionRows(sc, userId)).filter(row => !accepted.some(target => same(target, row)));
      return [...rows.map(({ provider, reference, state, refusals }) => ({ provider, reference, state, ended: state === 'not_performed' && refusalsEnded(refusals) })),
        ...accepted.map(({ provider, reference }) => ({ provider, reference, state: 'accepted' as const, ended: false }))];
    },
    async unstored() {
      await storeWaiting();
      return waiting.map(({ entry: { provider, reference, phase } }) => ({ provider, reference, answer: phase as 'accepted' | 'not_performed' }));
    },
  };
}
