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
  last_verified: z.object({ at: z.string(), state: z.string() }).nullable(), release_tries: z.number().int().nonnegative(),
});
export type OpenTrailPayment = z.infer<typeof payment>;
const page = z.object({ payments: z.array(payment), next: id.nullable() });

/** The case reference the server accepts: a reference, never a name or a message. */
export const isCaseReference = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$/.test(value);

/** Why it is on the list, in the order in which it has to be settled. */
export function reasonsOf(row: OpenTrailPayment): string[] {
  if (row.taken) return [
    ...(row.others_withdrawing ? ['Paid, and somebody who shares the fare asked to withdraw. Settle that payment first, then close this case'] : []),
    ...(row.others_unpaid ? ['Paid, and somebody else\'s share of the fare cannot be paid any more'] : []),
    ...(row.blocks_new_fare ? ['Paid, and a new fare for the same activity waits until this money went back in full'] : []),
    ...(row.refund_refused ? ['The card processor refused a refund'] : []),
    ...(row.refund_unanswered ? ['A refund was asked for more than an hour ago and has no answer'] : []),
  ];
  return [
    ...(row.capture_started_at ? ['The charge was started and has no confirmed outcome'] : []),
    ...(row.withdrawal_paused ? ['The payer asked to withdraw. That is on hold because somebody else\'s share of the fare was charged or is being charged'] : []),
    ...(row.permission_ended_at ? ['The permission ended, and the hold is not confirmed as released'] : []),
    ...(row.over ? ['The trip, the review or its terms have ended, so it cannot be charged any more'] : []),
  ];
}

/** Whether its case can be closed now. Not while somebody who shares the fare waits to withdraw: the server refuses it. */
export const canClose = (row: OpenTrailPayment) => row.taken && !row.others_withdrawing;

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

export async function closeTrailPayment(instruction: string, reference: string, session: Session): Promise<AdminApiResult<{ closed: true }>> {
  const result = await adminPost<unknown>(`/api/admin/trail-payments/${encodeURIComponent(instruction)}/close`, { case: reference }, { session });
  if (!result.ok) return result;
  const read = z.object({ closed: z.literal(true) }).safeParse(result.data);
  return read.success ? { ok: true, data: read.data } : { ok: false, uncertain: true, error: 'The answer could not be read. Refresh the list.' };
}
