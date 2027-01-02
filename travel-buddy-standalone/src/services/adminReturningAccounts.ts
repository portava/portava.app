/** Somebody who was banned and signed up again: what a ban can be for, and what the team decides about a new account.
 *   GET  /api/admin/returning-accounts?state=open|decided&page=1
 *   POST /api/admin/returning-accounts/:id/decide  { decision, reason } */
import { z } from 'zod';
import { adminGet, adminPost, type AdminApiResult, type AdminRequestOptions } from './adminApi.ts';

/** The server knows the same words (lib/banOffence.ts). A new account begins with this score if the person comes back. */
export const BAN_OFFENCES = [
  { value: 'spam', label: 'Spam', start: 40 },
  { value: 'fake_information', label: 'Fake information', start: 40 },
  { value: 'harassment', label: 'Harassment', start: 25 },
  { value: 'scam', label: 'Scam', start: 25 },
  { value: 'violence', label: 'Violence', start: 10 },
  { value: 'sexual', label: 'Sexual offence', start: 10 },
  { value: 'child_safety', label: 'Harm to a child', start: 10 },
  { value: 'other', label: 'Something else', start: 25 },
] as const;
export type BanOffence = (typeof BAN_OFFENCES)[number]['value'];
export const offenceOf = (value: BanOffence) => BAN_OFFENCES.find(offence => offence.value === value)!;

const row = z.object({
  id: z.string().uuid(), user_id: z.string().uuid(), offence: z.enum(BAN_OFFENCES.map(offence => offence.value) as [BanOffence, ...BanOffence[]]), matched_on: z.enum(['email', 'phone']),
  state: z.enum(['started', 'open', 'let_in', 'not_them', 'kept_out']), hold: z.enum(['none', 'limited', 'account']), start_score: z.number().nullable(),
  decided_at: z.string().nullable(), created_at: z.string(), handle: z.string().nullable(), display_name: z.string().nullable(),
});
const page = z.object({ enabled: z.boolean(), ready: z.boolean(), accounts: z.array(row), page: z.number(), more: z.boolean() });
export type ReturningAccount = z.infer<typeof row>;
export type ReturningPage = z.infer<typeof page>;
export type ReturningDecision = 'let_in' | 'not_them' | 'keep_out';
type Session = AdminRequestOptions['session'];

export async function listReturningAccounts(state: 'open' | 'decided', at: number, session: Session): Promise<AdminApiResult<ReturningPage>> {
  const result = await adminGet<unknown>(`/api/admin/returning-accounts?state=${state}&page=${at}`, { session });
  if (!result.ok) return result;
  const parsed = page.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'The list could not be read.' };
}

export async function decideReturningAccount(id: string, decision: ReturningDecision, reason: string, session: Session): Promise<AdminApiResult<true>> {
  const result = await adminPost<{ ok?: unknown; state?: unknown }>(`/api/admin/returning-accounts/${encodeURIComponent(id)}/decide`, { decision, reason }, { session });
  if (!result.ok) return result;
  return result.data?.ok === true && result.data.state === (decision === 'keep_out' ? 'kept_out' : decision) ? { ok: true, data: true }
    : { ok: false, uncertain: true, error: 'The decision could not be confirmed. Refresh the list before you try again.' };
}
