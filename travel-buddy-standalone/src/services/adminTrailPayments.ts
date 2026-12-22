/** Trail payments that somebody has to settle. The server decides what is listed, and what may be done with each. */
import { z } from 'zod';
import { adminGet, adminPost, type AdminApiResult } from './adminApi.ts';
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';

type Session = { owner: MessagingOwnerRequest; isCurrent: () => boolean };
const id = z.string().uuid(), when = z.string().nullable();
// Every field is needed to say why a payment is here. A row without one is not shown as if nothing were the matter.
const payment = z.object({
  instruction: id, trip: id, request: id, payer: id, provider: z.string(), amount: z.number().int().nonnegative().safe(), currency: z.string().regex(/^[A-Z]{3}$/),
  over: z.boolean(), taken: z.boolean(), capture_started_at: when, permission_ended_at: when, withdrawal_paused: z.boolean(), cancel_requested_at: when, operator_case: when, case_closed_ref: when,
  others_unpaid: z.boolean(), others_withdrawing: z.boolean(), blocks_new_fare: z.boolean(), refund_refused: z.boolean(), refund_unanswered: z.boolean(),
  refund_accepted: z.boolean(), refund_after_close: z.boolean(), credit_held: z.boolean(), credit_short: z.boolean(), refund_waiting: z.boolean(),
  case_open: z.boolean(), dispute_open: z.boolean().optional(), return_review: z.boolean().optional(), seen: z.string().regex(/^[0-9a-f]{64}$/), returned_twice: z.boolean(), return_owed: z.number().int().nonnegative().safe(), returned_outside: z.number().int().nonnegative().safe(),
  last_verified: z.object({ at: z.string(), state: z.string() }).nullable(), release_tries: z.number().int().nonnegative(),
});
export type OpenTrailPayment = z.infer<typeof payment>;
const page = z.object({ payments: z.array(payment), next: id.nullable() });

/** The case reference the server accepts: a reference, never a name or a message. */
export const isCaseReference = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$/.test(value);

/** Why it is on the list, in the order in which it has to be settled. */
export function reasonsOf(row: OpenTrailPayment): string[] {
  const held = row.credit_held ? ['The carrier credited money after the case was closed, or after money was sent back by hand. Nothing is refunded for it until you say below what already went back'] : [];
  if (row.taken && !row.case_open) return ['The case is closed, and money still has to go back to the payer', ...held];
  if (row.taken) return [
    ...(row.return_review ? ['A return was corrected or reversed. Reconcile the payment before closing this case.'] : []),
    ...(row.returned_twice ? ['The money went back twice: it was recorded as sent back by hand, and then the card processor returned it as well'] : []),
    ...(row.others_withdrawing ? ['Paid, and somebody who shares the fare asked to withdraw. Settle that payment first, then close this case'] : []),
    ...(row.others_unpaid ? ['Paid, and somebody else\'s share of the fare cannot be paid any more'] : []),
    ...(row.blocks_new_fare ? ['Paid, and a new fare for the same activity waits until this money went back in full'] : []),
    ...(row.refund_refused ? ['The card processor refused a refund'] : []),
    ...(row.refund_unanswered ? ['A refund was asked for more than an hour ago and has no answer'] : []),
    ...(row.refund_accepted ? ['The card processor accepted a refund more than an hour ago and has not said how it ended'] : []),
    ...(row.refund_after_close ? ['The card processor took a refund up after the case was closed. The money may be on its way'] : []),
    ...held,
    ...(row.credit_short ? ['A part of what the carrier credited was sent back by hand. The rest has to go back by hand as well'] : []),
  ];
  return [
    ...(row.capture_started_at ? ['The charge was started and has no confirmed outcome'] : []),
    ...(row.withdrawal_paused ? ['The payer asked to withdraw. That is on hold because somebody else\'s share of the fare was charged or is being charged'] : []),
    ...(row.permission_ended_at ? ['The permission ended, and the hold is not confirmed as released'] : []),
    ...(row.over ? ['The trip, the review or its terms have ended, so it cannot be charged any more'] : []),
  ];
}

/** Whether its case can be closed now. Not while somebody who shares the fare waits to withdraw, nor while a refund may be on its way: the server refuses it. */
export const canClose = (row: OpenTrailPayment) => row.taken && row.case_open && !row.others_withdrawing && !row.refund_waiting;

export async function listTrailPayments(after: string | null, session: Session): Promise<AdminApiResult<z.infer<typeof page>>> {
  const result = await adminGet<unknown>('/api/admin/trail-payments' + (after ? '?after=' + encodeURIComponent(after) : ''), { session });
  if (!result.ok) return result;
  const read = page.safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, error: 'The list could not be verified.' };
}

/** The answer is the processor's: 'canceled', what was taken, or 'reconciling'. */
export async function cancelTrailPayment(instruction: string, reference: string, session: Session): Promise<AdminApiResult<{ state: string }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/cancel`, { case: reference }, { session });
  if (!result.ok) return result;
  const read = z.object({ state: z.string() }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}

/** `seen` is from the list. The server refuses to close what looks different by now. */
export async function closeTrailPayment(instruction: string, reference: string, seen: string, session: Session): Promise<AdminApiResult<{ closed: true }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/close`, { case: reference, seen }, { session });
  if (!result.ok) return result;
  const read = z.object({ closed: z.literal(true) }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}

/** Money that an operator sent back outside the card processor. Nought: they said that nothing was. A corrected entry stays readable and counts no longer. */
const returned = z.object({ entry: id, instruction: id, trip: id, payer: id, provider: z.string(), amount: z.number().int().nonnegative().safe(), currency: z.string().regex(/^[A-Z]{3}$/),
  case: z.string(), recorded_at: z.string(), corrected_at: when, corrected_case: when });
export type ReturnedByHand = z.infer<typeof returned>;
const returnedPage = z.object({ returns: z.array(returned), next: id.nullable() });

export async function listReturnedByHand(before: string | null, session: Session): Promise<AdminApiResult<z.infer<typeof returnedPage>>> {
  const result = await adminGet<unknown>('/api/admin/trail-payments/returns' + (before ? '?before=' + encodeURIComponent(before) : ''), { session });
  if (!result.ok) return result;
  const read = returnedPage.safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, error: 'The list could not be verified.' };
}

/** `entry` is chosen by the caller and stays the same when it is sent again, so that the money counts once. The answer names another one
 *  when this amount was on record under this case already. `owed`: what still has to go back. */
export async function recordReturnedByHand(instruction: string, said: { entry: string; case: string; amount_minor: number }, session: Session): Promise<AdminApiResult<{ entry: string; owed: number }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/returns`, said, { session });
  if (!result.ok) return result;
  const read = z.object({ entry: id, owed: z.number().int().nonnegative() }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}

export async function correctReturnedByHand(entry: string, reference: string, session: Session): Promise<AdminApiResult<{ owed: number }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/returns/${encodeURIComponent(entry)}/correct`, { case: reference }, { session });
  if (!result.ok) return result;
  const read = z.object({ corrected: z.literal(true), owed: z.number().int().nonnegative() }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}
