/** A durable record of each request sent to an identity vendor to erase its copy.
 *
 * The request cannot be undone, and none of the three vendors' replies to a
 * second one has been verified. So it follows the rule canonical media removal
 * already uses: record the intent, send once, record the answer.
 *
 *   dispatched      the request may have been sent. With no answer recorded it is
 *                   never sent again, because a worker that stopped just before
 *                   sending and one that lost the reply leave the same evidence.
 *   accepted        the vendor answered that it accepted the request. That is not
 *                   proof that its copy is gone: Stripe answers 200 while the
 *                   erasure is still being processed, and Persona documents that
 *                   related records follow later. Nothing here looks again.
 *   not_performed   there is proof nothing was erased: the request never left, or
 *                   the vendor refused it. Only this state allows another send.
 *
 * Rows live in the service-only admin audit table beside the authorization that
 * 4040 writes for the same attempt. They are append-only. The primary key is
 * derived from the vendor reference and the send number, so two workers cannot
 * both hold the right to send. The opaque vendor reference is kept in the row:
 * without it nobody can ask the vendor about the outcome. The row goes with the
 * profile when the Auth identity is deleted, as every other row about them does.
 * Before that, settleVendorCopies keeps each unanswered reference without the
 * person. While one is `not_performed`, the Auth identity is not deleted. */
import { createHash, randomUUID } from 'node:crypto';
import { isPaymentsLiveModeRefusal } from '../../lib/paymentsMode.js';

export const IDENTITY_REDACTION_ACTION = 'account_identity_redaction';
/** A vendor copy may remain, so the identity deletion was withheld. */
export const IDENTITY_COPY_UNSETTLED = 'identity_copy_unsettled';
export interface RedactionTarget { provider: string; reference: string }
export type RedactionState = 'none' | 'dispatched' | 'accepted' | 'not_performed';
type Phase = Exclude<RedactionState, 'none'>;
interface Entry extends RedactionTarget { sequence: number; phase: Phase }
interface Claim { p_admin: string; p_request: string; p_generation: string }

export interface IdentityRedactionJournal {
  /** References an earlier attempt recorded and never saw accepted. Their
   * identity_verifications row may already be gone. */
  outstanding(): Promise<RedactionTarget[]>;
  /** Send at most once. Resolves only when the vendor is known to have accepted. */
  once(target: RedactionTarget, send: () => Promise<void>): Promise<void>;
  /** Every reference on record, read again now. An answer this attempt heard
   * counts even where it could not be stored. */
  standing(): Promise<Array<RedactionTarget & { state: Phase }>>;
  /** Answers this attempt heard and still cannot store, after one more try. A
   * later attempt reads each as silence, so this one has to name them. */
  unstored(): Promise<Array<RedactionTarget & { answer: 'accepted' | 'not_performed' }>>;
}

export class RedactionUnresolved extends Error { override name = 'RedactionUnresolved'; }
/** Nothing was sent and nothing durable names the reference. Its row must stay,
 * so the deletion stops here and a retry is safe. */
export const keepReferences = <T extends Error>(error: T): T & { keepReferences: true } => Object.assign(error, { keepReferences: true as const });

/** Proof that the vendor erased nothing. A timeout, a lost connection, a 5xx and
 * an unreadable 2xx are all silent about that, and so are 408 and 409. */
export function provesNotPerformed(error: unknown): boolean {
  const { notSent, httpStatus } = (error ?? {}) as { notSent?: unknown; httpStatus?: unknown };
  return notSent === true || isPaymentsLiveModeRefusal(error) || (typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 409);
}

/** One row per reference, send number and phase: the key is the mutual exclusion. */
function entryId({ provider, reference, sequence, phase }: Entry): string {
  const hex = createHash('sha256').update(JSON.stringify(['account-identity-redaction', provider, reference, sequence, phase])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function parseEntry(metadata: any): Entry {
  const { provider, reference, sequence, phase } = metadata ?? {};
  if (typeof provider !== 'string' || typeof reference !== 'string' || !reference || !Number.isSafeInteger(sequence) || sequence < 1
    || !['dispatched', 'accepted', 'not_performed'].includes(phase)) throw new Error('Identity redaction record is unreadable');
  return { provider, reference, sequence, phase };
}

/** The last word on each reference. An answer outranks the dispatch it answers. */
export function redactionStates(rows: ReadonlyArray<{ metadata: unknown }>): Array<RedactionTarget & { sequence: number; state: Phase }> {
  // Rows arrive in UUID order. Reconstruct dispatch before answer for each
  // attempt. A later attempt requires proof that the earlier send did nothing.
  const latest = new Map<string, Entry>();
  const ordered = rows.map(row => parseEntry(row.metadata)).sort((a, b) =>
    a.sequence - b.sequence || Number(b.phase === 'dispatched') - Number(a.phase === 'dispatched'));
  for (const entry of ordered) {
    const key = JSON.stringify([entry.provider, entry.reference]);
    const held = latest.get(key);
    const valid = entry.phase === 'dispatched'
      ? (!held ? entry.sequence === 1 : held.phase === 'not_performed' && entry.sequence === held.sequence + 1)
      : held?.phase === 'dispatched' && held.sequence === entry.sequence;
    if (!valid) throw new Error('Identity redaction history is unreadable');
    latest.set(key, entry);
  }
  return [...latest.values()].map(({ phase, ...entry }) => ({ ...entry, state: phase }));
}

export async function readRedactionRows(sc: any, userId: string): Promise<Array<{ metadata: unknown }>> {
  const { data, error } = await sc.from('moderation_actions').select('id, metadata').eq('target_user_id', userId)
    .eq('action_type', IDENTITY_REDACTION_ACTION).order('id', { ascending: true }).limit(1000);
  if (error || !Array.isArray(data) || data.length >= 1000) throw new Error('Identity redaction records could not be read');
  return data;
}

/** `earlierUnrecorded`: an earlier attempt may have asked and kept no record. A
 * reference with no row may then have been sent already, so it is recorded as
 * exactly that and left for a person. */
export function identityRedactionJournal(sc: any, userId: string, claim: Claim, earlierUnrecorded = false): IdentityRedactionJournal {
  let loaded: Promise<ReturnType<typeof redactionStates>> | undefined;
  const states = () => loaded ??= readRedactionRows(sc, userId).then(redactionStates).catch(error => { throw keepReferences(error); });
  const accepted: RedactionTarget[] = [], same = (a: RedactionTarget, b: RedactionTarget) => a.provider === b.provider && a.reference === b.reference;

  /** True only when this call's own row is known to be stored. */
  async function append(entry: Entry, nonce: string = randomUUID()): Promise<boolean> {
    const id = entryId(entry);
    const { error } = await sc.from('moderation_actions').insert({
      id, target_user_id: userId, performed_by: claim.p_admin, action_type: IDENTITY_REDACTION_ACTION,
      reason: 'Erasure of the identity provider copy during permanent account deletion',
      metadata: { deletion_request_id: claim.p_request, generation: claim.p_generation, ...entry, nonce },
    });
    if (!error) return true;
    // The insert may have committed and lost its reply. Only our own nonce proves it.
    const stored = await sc.from('moderation_actions').select('metadata').eq('id', id).maybeSingle();
    return !stored.error && stored.data?.metadata?.nonce === nonce;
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
      return (await states()).filter(({ state }) => state !== 'accepted').map(({ provider, reference }) => ({ provider, reference }));
    },
    async once(target, send) {
      const known = (await states()).find(entry => entry.provider === target.provider && entry.reference === target.reference);
      if (known?.state === 'accepted') return;
      if (known?.state === 'dispatched') throw new RedactionUnresolved('already sent once with no recorded answer; not sent again');
      const entry = { ...target, sequence: (known?.sequence ?? 0) + 1 }, dispatch = { ...entry, phase: 'dispatched' as const }, nonce = randomUUID();
      // Finding our own nonce in the row proves that this worker holds the right to send.
      if (!await append(dispatch, nonce) && !await append(dispatch, nonce)) throw keepReferences(new RedactionUnresolved('not sent: the dispatch could not be recorded, or another worker holds it'));
      if (!known && earlierUnrecorded) throw new RedactionUnresolved('not sent: an earlier attempt may have asked already and kept no record');
      try { await send(); }
      catch (error) {
        if (provesNotPerformed(error)) await appendAnswer({ ...entry, phase: 'not_performed' });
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
      return [...rows.map(({ provider, reference, state }) => ({ provider, reference, state })), ...accepted.map(target => ({ ...target, state: 'accepted' as const }))];
    },
    async unstored() {
      await storeWaiting();
      return waiting.map(({ entry: { provider, reference, phase } }) => ({ provider, reference, answer: phase as 'accepted' | 'not_performed' }));
    },
  };
}
