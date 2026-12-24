/** Trail payments that somebody has to settle. The server decides what is listed, and what may be done with each. */
import { z } from 'zod';
import { adminGet, adminPost, type AdminApiResult } from './adminApi.ts';
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';

type Session = { owner: MessagingOwnerRequest; isCurrent: () => boolean };
const id = z.string().uuid(), when = z.string().nullable(), minor = z.number().int().nonnegative().safe();
/** A refund that was granted, or a credit of the carrier that an operator has to know about, and how it stands (trail_fare_refunds in 4395). `sent`: by hand for it. `owes`: what still has to go back for it.
 *  `same_as`: it is no further money, and that one has the right amount. `asks`: an operator has to say what it is before anything can go back for it.
 *  `guess`: the processor took a refund back and did not say which. It may have been another one. */
const refund = z.object({ credit: z.string().min(1), amount: minor, state: z.enum(['done', 'undone', 'asked', 'accepted', 'accepted_after_close', 'refused', 'ended', 'replaced', 'held', 'offered', 'short', 'by_hand', 'covered']),
  sent: minor, owes: minor, same_as: z.string().nullable(), asks: z.enum(['back', 'changed', 'new']).nullable(), guess: z.boolean() });
// Every field is needed to say why a payment is here. A row without one is not shown as if nothing were the matter.
const payment = z.object({
  instruction: id, trip: id, request: id, payer: id, provider: z.string(), amount: z.number().int().nonnegative().safe(), currency: z.string().regex(/^[A-Z]{3}$/),
  over: z.boolean(), taken: z.boolean(), capture_started_at: when, permission_ended_at: when, withdrawal_paused: z.boolean(), cancel_requested_at: when, operator_case: when, case_closed_ref: when,
  others_unpaid: z.boolean(), others_withdrawing: z.boolean(), blocks_new_fare: z.boolean(), refund_refused: z.boolean(), refund_unanswered: z.boolean(),
  refund_accepted: z.boolean(), refund_after_close: z.boolean(), credit_held: z.boolean(), credit_short: z.boolean(), credit_changed: z.boolean(), refund_ended: z.boolean(), refund_waiting: z.boolean(),
  dispute_open: z.boolean(), bank_after_return: z.boolean(), refund_after_return: z.boolean(), return_corrected: z.boolean(), refund_undone: z.boolean(),
  case_open: z.boolean(), seen: z.string().regex(/^[0-9a-f]{64}$/), returned_twice: z.boolean(),
  // Of what is owed, an operator sends `by_hand`, the payer can take `payer_can_take`, and the processor accepted `with_processor`. `case_by_hand`: what the closed case promised to send, and `promise_void`: what of that is not needed any more, or not certain. `promise_other`: how much of `promise_void` is for something that nobody had credited.
  // `bank_returned` and `refunded_directly` went back without a name: through the payer's bank, or as a refund that nobody asked for here.
  // `unclaimed`: what the payer can take besides that and never asked for. It is owed all the same, and nobody has to do anything about it.
  return_owed: minor, by_hand: minor, payer_can_take: minor, with_processor: minor, case_by_hand: minor, promise_void: minor, promise_other: minor, unclaimed: minor, left: minor, returned_outside: minor, bank_returned: minor, refunded_directly: minor, refunds: z.array(refund), maybe_replaced: z.array(z.string()),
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
    ...(!row.case_open && row.return_owed > 0 ? [row.case_closed_ref ? 'The case is closed, and money still has to go back to the payer' : 'Money still has to go back to the payer'] : []),
    ...(row.dispute_open ? ['The payer\'s bank has not decided a dispute, and may take the money back itself'] : []),
    ...(row.returned_twice ? ['More went back than should have. Money that is on record as sent back by hand also went back in another way, or more was sent than was charged'] : []),
    ...(row.promise_void > 0 ? [`Case ${row.case_closed_ref} said that it sends money by hand, and that is not needed any more, or not certain. Some went back in another way, the payer can take it, or the carrier credited something since that may be the same money`] : []),
    ...(row.bank_after_return ? ['The payer\'s bank took money back after some had been sent back by hand'] : []),
    ...(row.refund_after_return ? ['The card processor refunded money that nobody asked for here, after some had been sent back by hand'] : []),
    ...(row.return_corrected ? ['An entry about money that was sent back by hand was wrong, and that money has not gone back in another way'] : []),
    ...(row.refund_undone ? ['The card processor had reported a refund and took that back'] : []),
    ...(row.others_withdrawing ? ['Paid, and somebody who shares the fare asked to withdraw. Settle that payment first, then close this case'] : []),
    ...(row.others_unpaid ? ['Paid, and somebody else\'s share of the fare cannot be paid any more'] : []),
    ...(row.blocks_new_fare ? ['Paid, and a new fare for the same activity waits until this money went back in full'] : []),
    ...(row.refund_refused ? ['The card processor refused a refund, or took one back that had gone through'] : []),
    ...(row.refund_unanswered ? ['A refund was asked for more than an hour ago and has no answer'] : []),
    ...(row.refund_ended && !row.case_closed_ref ? ['A refund had no answer and is not sent any more, because somebody recorded money for it, or the card processor returned some by itself. Not all of it has gone back'] : []),
    ...(row.refund_accepted ? ['The card processor accepted a refund more than an hour ago and has not said how it ended'] : []),
    ...(row.refund_after_close ? ['The card processor took a refund up after the case was closed. The money may be on its way'] : []),
    ...(row.credit_held ? ['A refund or credit waits for your answer below. Until then nobody sends it, and the payer cannot take it'] : []),
    ...(row.credit_short ? ['The payer cannot take a credit, because money of this payment went back in another way or is on its way, or the carrier credited something else since. What is owed for it has to go back by hand'] : []),
    ...(row.credit_changed ? ['The carrier states another amount now for a refund that was asked for already. Ask the carrier which one is right. Nothing goes back for the difference by itself'] : []),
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
  done: 'went through', undone: 'went through, and the card processor took it back, or a part of it', asked: 'was sent to the card processor and has no answer yet', accepted: 'was accepted by the card processor, and has not ended yet',
  accepted_after_close: 'was accepted by the card processor after the case was closed, and has not ended yet', refused: 'was refused by the card processor',
  ended: 'had no answer, and is not sent any more. It may have gone through all the same', replaced: 'is no further money: it is the same as another one',
  held: 'was credited by the carrier and waits for your answer', offered: 'was credited by the carrier, and the payer can take it', short: 'was credited by the carrier, and has to go back by hand', by_hand: 'was credited by the carrier, and does not have to go back any more',
  covered: 'was credited by the carrier, and went back or is on its way as another refund',
};
export const standsAs = (one: TrailRefund) => STANDS[one.state];
/** Those that are money of their own. Money sent by hand can be for each of them. */
export const ownMoney = (row: OpenTrailPayment) => row.refunds.filter(one => one.same_as === null);
const ASKS: Record<NonNullable<TrailRefund['asks']>, string> = {
  back: 'Money of this payment went back in another way. Find out whether it was for this one, and say so before anybody sends anything',
  changed: 'Somebody had said that this is the same money as another one, and the carrier changed an amount since. Say once more what it is',
  new: 'The carrier credited this after somebody had settled something here. Find out whether it is new money, and say so before the payer can take it',
};
/** What an operator has to say about it first. */
export const askedAbout = (one: TrailRefund) => one.asks && ASKS[one.asks];
/** Whether it can be the money that the closed case said that it sends. Nobody credited it then, or not yet. What was promised for another refund, which went through since, is not for this one. */
export const isPromised = (row: OpenTrailPayment, one: TrailRefund) => row.promise_other > 0 && one.asks === 'new';
/** How much of what the case said that it sends was for another refund and is not settled. Saying what a credit is would drop that without a word. */
export const promisedElse = (row: OpenTrailPayment) => row.promise_void - row.promise_other;
/** Whether some money went back that is on record for none of them. The server knows how much of it is spoken for. */
export const wentUnnamed = (row: OpenTrailPayment) => row.bank_returned + row.refunded_directly + row.returned_outside - row.refunds.reduce((sum, one) => sum + one.sent, 0) > 0;
const moving = (one: TrailRefund) => ['asked', 'accepted', 'accepted_after_close'].includes(one.state);
/** The others that this one can be the same money as. The other one has the right amount then, so that a pair with two amounts is there both ways round, and one with the same amount once:
 *  then the earlier one stands, but of two credits the later one, because the payer can take only what the carrier states now. Nothing is said about one that is on its way, or when it changes nothing. */
const credited = (one: TrailRefund) => ['held', 'offered', 'short'].includes(one.state);
export const sameAs = (row: OpenTrailPayment, one: TrailRefund) => one.same_as !== null || moving(one) ? []
  : ownMoney(row).filter(other => other.credit !== one.credit && one.owes + other.owes > 0 && (other.amount !== one.amount || moving(other) || (row.refunds.indexOf(other) < row.refunds.indexOf(one)) !== (credited(one) && credited(other))));

export async function listTrailPayments(after: string | null, session: Session): Promise<AdminApiResult<z.infer<typeof page>>> {
  // Closed payments count toward the database work limit. Keep looking
  // through empty windows, but never continue on behalf of a stale viewer.
  let cursor = after;
  while (session.isCurrent() && session.owner.isCurrent()) {
    const result = await adminGet<unknown>('/api/admin/trail-payments' + (cursor ? '?after=' + encodeURIComponent(cursor) : ''), { session });
    if (!result.ok) return result;
    const read = page.safeParse(result.data);
    if (!read.success || (cursor && read.data.next && read.data.next.toLowerCase() <= cursor.toLowerCase())) {
      return { ok: false, error: 'The list could not be verified.' };
    }
    if (read.data.payments.length || !read.data.next) return { ok: true, data: read.data };
    cursor = read.data.next;
  }
  return { ok: false, error: 'The list is no longer current.' };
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
 *  as `covers` of what went back without a name. A corrected entry stays readable and counts no longer. */
const returned = z.object({ entry: id, instruction: id, trip: id, payer: id, provider: z.string(), amount: minor, currency: z.string().regex(/^[A-Z]{3}$/),
  answer: z.enum(['sent', 'nothing', 'same']), credit: z.string().nullable(), same_as: z.string().nullable(), covers: minor, case: z.string(), recorded_at: z.string(), corrected_at: when, corrected_case: when });
export type ReturnedByHand = z.infer<typeof returned>;
const returnedPage = z.object({ returns: z.array(returned), next: id.nullable() });

export async function listReturnedByHand(before: string | null, session: Session): Promise<AdminApiResult<z.infer<typeof returnedPage>>> {
  const result = await adminGet<unknown>('/api/admin/trail-payments/returns' + (before ? '?before=' + encodeURIComponent(before) : ''), { session });
  if (!result.ok) return result;
  const read = returnedPage.safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, error: 'The list could not be verified.' };
}

/** `entry` is chosen by the caller and stays the same when it is sent again, so that the money counts once. The answer names another one
 *  when this amount was on record under this case already. `credit`: what it is for, and null: for none of the refunds. `owed`: what still has to go back.
 *  A refusal with the reason 'already_sent' is a question: money that has left all the same is recorded with `already_sent`.
 *  So is the reason 'split': this one does not need so much, and others do, or the case said so. That all of it was for this one is recorded with `whole`.
 *  The reason 'other_entry': an entry like this is on record or was corrected, so that saying it once more takes another `entry`. */
export async function recordReturnedByHand(instruction: string, said: { entry: string; case: string; amount_minor: number; credit?: string | null; already_sent?: boolean; whole?: boolean }, session: Session): Promise<AdminApiResult<{ entry: string; owed: number }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/returns`, said, { session });
  if (!result.ok) return result;
  const read = z.object({ entry: id, owed: minor }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}

/** `credit` is the same money as `same_as`, which has the right amount, or, with null, as money that went back without a name. It does not have to go back as well then.
 *  A refusal with the reason 'smaller' is a question: that `same_as` is smaller, and right all the same, is recorded with `smaller`. */
export async function recordSameMoney(instruction: string, said: { entry: string; case: string; credit: string; same_as: string | null; smaller?: boolean }, session: Session): Promise<AdminApiResult<{ entry: string; owed: number }>> {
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
