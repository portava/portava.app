/** Trail payments that somebody has to settle. The server decides what is listed, and what may be done with each. */
import { z } from 'zod';
import { adminGet, adminPost, type AdminApiResult } from './adminApi.ts';
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';

type Session = { owner: MessagingOwnerRequest; isCurrent: () => boolean };
const id = z.string().uuid(), when = z.string().nullable(), minor = z.number().int().nonnegative().safe();
/** A refund that was granted, or a credit of the carrier that waits for an operator, and how it stands (trail_fare_credits in 4395). */
const refund = z.object({ credit: z.string().min(1), amount: minor, state: z.enum(['done', 'asked', 'accepted', 'accepted_after_close', 'refused', 'ended', 'replaced', 'held', 'offered', 'short', 'by_hand']) });
// Every field is needed to say why a payment is here. A row without one is not shown as if nothing were the matter.
const payment = z.object({
  instruction: id, trip: id, request: id, payer: id, provider: z.string(), amount: z.number().int().nonnegative().safe(), currency: z.string().regex(/^[A-Z]{3}$/),
  over: z.boolean(), taken: z.boolean(), capture_started_at: when, permission_ended_at: when, withdrawal_paused: z.boolean(), cancel_requested_at: when, operator_case: when, case_closed_ref: when,
  others_unpaid: z.boolean(), others_withdrawing: z.boolean(), blocks_new_fare: z.boolean(), refund_refused: z.boolean(), refund_unanswered: z.boolean(),
  refund_accepted: z.boolean(), refund_after_close: z.boolean(), credit_held: z.boolean(), credit_short: z.boolean(), refund_waiting: z.boolean(),
  dispute_open: z.boolean(), bank_after_return: z.boolean(), return_corrected: z.boolean(), refund_undone: z.boolean(),
  case_open: z.boolean(), seen: z.string().regex(/^[0-9a-f]{64}$/), returned_twice: z.boolean(),
  // Of what is owed, an operator sends `by_hand`, the payer can take `payer_can_take`, and the processor accepted `with_processor`. `case_by_hand`: what the closed case promised to send.
  return_owed: minor, by_hand: minor, payer_can_take: minor, with_processor: minor, case_by_hand: minor, left: minor, returned_outside: minor, bank_returned: minor, refunds: z.array(refund), maybe_replaced: z.array(z.string()),
  last_verified: z.object({ at: z.string(), state: z.string() }).nullable(), release_tries: z.number().int().nonnegative(),
});
export type OpenTrailPayment = z.infer<typeof payment>;
export type TrailRefund = z.infer<typeof refund>;
const page = z.object({ payments: z.array(payment), next: id.nullable() });

/** The case reference the server accepts: a reference, never a name or a message. */
export const isCaseReference = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$/.test(value);

/** Why it is on the list, in the order in which it has to be settled. A closed case keeps its reasons, so that whoever sends the money knows what for. Empty: nobody has to do anything. */
export function reasonsOf(row: OpenTrailPayment): string[] {
  if (row.taken) return [
    ...(!row.case_open && row.return_owed > 0 ? ['The case is closed, and money still has to go back to the payer'] : []),
    ...(row.dispute_open ? ['The payer\'s bank has not decided a dispute, and may take the money back itself'] : []),
    ...(row.returned_twice ? ['More went back than should have. Money that is on record as sent back by hand also went back in another way, or more was sent than was charged'] : []),
    ...(row.bank_after_return ? ['The payer\'s bank took money back after some had been sent back by hand'] : []),
    ...(row.return_corrected ? ['An entry about money that was sent back by hand was wrong, and that money has not gone back in another way'] : []),
    ...(row.refund_undone ? ['The card processor had reported a refund and took that back'] : []),
    ...(row.others_withdrawing ? ['Paid, and somebody who shares the fare asked to withdraw. Settle that payment first, then close this case'] : []),
    ...(row.others_unpaid ? ['Paid, and somebody else\'s share of the fare cannot be paid any more'] : []),
    ...(row.blocks_new_fare ? ['Paid, and a new fare for the same activity waits until this money went back in full'] : []),
    ...(row.refund_refused ? ['The card processor refused a refund'] : []),
    ...(row.refund_unanswered ? ['A refund was asked for more than an hour ago and has no answer'] : []),
    ...(row.refund_accepted ? ['The card processor accepted a refund more than an hour ago and has not said how it ended'] : []),
    ...(row.refund_after_close ? ['The card processor took a refund up after the case was closed. The money may be on its way'] : []),
    ...(row.credit_held ? ['The carrier credited money after the case was closed, or after somebody recorded money that was sent by hand. The payer cannot take it until you say below what it is'] : []),
    ...(row.credit_short ? ['The payer cannot take a credit any more, because a part of the money went back in another way. The rest has to go back by hand'] : []),
  ];
  return [
    ...(row.capture_started_at ? ['The charge was started and has no confirmed outcome'] : []),
    ...(row.withdrawal_paused ? ['The payer asked to withdraw. That is on hold because somebody else\'s share of the fare was charged or is being charged'] : []),
    ...(row.permission_ended_at ? ['The permission ended, and the hold is not confirmed as released'] : []),
    ...(row.over ? ['The trip, the review or its terms have ended, so it cannot be charged any more'] : []),
  ];
}

/** Whether its case can be closed now. Not while somebody who shares the fare waits to withdraw, while a refund may be on its way or while the payer's bank decides: the server refuses it. */
export const canClose = (row: OpenTrailPayment) => row.taken && row.case_open && !row.others_withdrawing && !row.refund_waiting && !row.dispute_open;

const STANDS: Record<TrailRefund['state'], string> = {
  done: 'went through', asked: 'was sent to the card processor and has no answer yet', accepted: 'was accepted by the card processor, and has not ended yet',
  accepted_after_close: 'was accepted by the card processor after the case was closed, and has not ended yet', refused: 'was refused by the card processor',
  ended: 'had no answer when the case was closed, and is not sent any more', replaced: 'is no further money: it is the same as another one, or as money sent by hand',
  held: 'was credited by the carrier and waits for your answer', offered: 'was credited by the carrier, and the payer can take it', short: 'was credited by the carrier, and has to go back by hand', by_hand: 'was sent back by hand, or a part of it',
};
export const standsAs = (one: TrailRefund) => STANDS[one.state];
/** Those that money sent by hand can be for. */
export const payable = (row: OpenTrailPayment) => row.refunds.filter(one => ['refused', 'ended', 'held', 'offered', 'short', 'by_hand'].includes(one.state));
/** The others that can be the same money as this one. Only for one that would have to go back by hand, or that waits for an answer. The server checks what they stand for already.
 * One that is no further money itself only when it came before: the carrier can state the same money a third time, and the first two are spoken for then. */
export const sameAs = (row: OpenTrailPayment, one: TrailRefund) => !['refused', 'ended', 'held', 'offered', 'short'].includes(one.state) ? []
  : row.refunds.filter((other, n) => other.credit !== one.credit && (other.state !== 'replaced' || n < row.refunds.indexOf(one)) && other.amount >= one.amount);

export async function listTrailPayments(after: string | null, session: Session): Promise<AdminApiResult<z.infer<typeof page>>> {
  const result = await adminGet<unknown>('/api/admin/trail-payments' + (after ? '?after=' + encodeURIComponent(after) : ''), { session });
  if (!result.ok) return result;
  const read = page.safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, error: 'The list could not be verified.' };
}

/** Any payment, also one that has left the list, by its number or by a case that is on record with it. */
export async function findTrailPayments(word: string, session: Session): Promise<AdminApiResult<z.infer<typeof page>>> {
  const result = await adminGet<unknown>('/api/admin/trail-payments/find?word=' + encodeURIComponent(word), { session });
  if (!result.ok) return result;
  const read = page.pick({ payments: true }).safeParse(result.data);
  return read.success ? { ok: true, data: { ...read.data, next: null } } : { ok: false, error: 'What was found could not be verified.' };
}

/** The answer is the processor's: 'canceled', what was taken, or 'reconciling'. */
export async function cancelTrailPayment(instruction: string, reference: string, session: Session): Promise<AdminApiResult<{ state: string }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/cancel`, { case: reference }, { session });
  if (!result.ok) return result;
  const read = z.object({ state: z.string() }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}

/** `seen` is from the list. The server refuses to close what looks different by now. `byHand`: what the operator sends back by hand from now on. The payment stays on the list until that is recorded. */
export async function closeTrailPayment(instruction: string, reference: string, seen: string, byHand: number, session: Session): Promise<AdminApiResult<{ closed: true }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/close`, { case: reference, seen, by_hand_minor: byHand }, { session });
  if (!result.ok) return result;
  const read = z.object({ closed: z.literal(true) }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}

/** What an operator said about money that goes back outside the card processor: it was sent, nothing was sent for `credit`, or `credit` is the same money as `same_as` or, without that,
 *  as what is on record as sent. A corrected entry stays readable and counts no longer. */
const returned = z.object({ entry: id, instruction: id, trip: id, payer: id, provider: z.string(), amount: minor, currency: z.string().regex(/^[A-Z]{3}$/),
  answer: z.enum(['sent', 'nothing', 'same']), credit: z.string().nullable(), same_as: z.string().nullable(), case: z.string(), recorded_at: z.string(), corrected_at: when, corrected_case: when });
export type ReturnedByHand = z.infer<typeof returned>;
const returnedPage = z.object({ returns: z.array(returned), next: id.nullable() });

export async function listReturnedByHand(before: string | null, session: Session): Promise<AdminApiResult<z.infer<typeof returnedPage>>> {
  const result = await adminGet<unknown>('/api/admin/trail-payments/returns' + (before ? '?before=' + encodeURIComponent(before) : ''), { session });
  if (!result.ok) return result;
  const read = returnedPage.safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, error: 'The list could not be verified.' };
}

/** `entry` is chosen by the caller and stays the same when it is sent again, so that the money counts once. The answer names another one
 *  when this amount was on record under this case already. `credit`: what it is for. `owed`: what still has to go back.
 *  A refusal with the reason 'already_sent' is a question: money that has left all the same is recorded with `already_sent`. */
export async function recordReturnedByHand(instruction: string, said: { entry: string; case: string; amount_minor: number; credit?: string; already_sent?: boolean }, session: Session): Promise<AdminApiResult<{ entry: string; owed: number }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/returns`, said, { session });
  if (!result.ok) return result;
  const read = z.object({ entry: id, owed: minor }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}

/** `credit` is the same money as `sameAs`, or, with null, as what is on record as sent by hand. It does not have to go back as well then. */
export async function recordSameMoney(instruction: string, said: { entry: string; case: string; credit: string; same_as: string | null }, session: Session): Promise<AdminApiResult<{ entry: string; owed: number }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/replaced`, said, { session });
  if (!result.ok) return result;
  const read = z.object({ entry: id, owed: minor }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}

/** `leaving`: the payer's account is being deleted already, or is gone. */
export async function correctReturnedByHand(entry: string, reference: string, session: Session): Promise<AdminApiResult<{ owed: number; leaving: boolean }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/returns/${encodeURIComponent(entry)}/correct`, { case: reference }, { session });
  if (!result.ok) return result;
  const read = z.object({ corrected: z.literal(true), owed: minor, leaving: z.boolean() }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}
