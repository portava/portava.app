/** Somebody who was banned and signed up again: what a ban can be for, and what the team answers about a match.
 *   GET  /api/admin/returning-accounts?state=open|decided&page=1
 *   POST /api/admin/returning-accounts/:id/decide  { decision, reason }
 *   POST /api/admin/returning-accounts/:id/ask      asks the person before anybody decides
 *   GET, POST /api/admin/bans-to-review[/:userId]
 *   GET, POST /api/admin/safety-cases               POST /api/admin/safety-cases/:ref/confirm, /end
 * A match changes nothing for the person. A restriction is a decision of its own (fiveMarkets.ts). */
import { z } from 'zod';
import { adminGet, adminPost, type AdminApiResult, type AdminRequestOptions } from './adminApi.ts';

/** The server knows the same words (lib/banOffence.ts). */
export const BAN_OFFENCES = [
  { value: 'spam', label: 'Spam' }, { value: 'fake_information', label: 'Fake information' }, { value: 'harassment', label: 'Harassment' }, { value: 'scam', label: 'Scam' },
  { value: 'violence', label: 'Violence' }, { value: 'sexual', label: 'Sexual offence' }, { value: 'child_safety', label: 'Harm to a child' }, { value: 'other', label: 'Something else' },
] as const;
export type BanOffence = (typeof BAN_OFFENCES)[number]['value'];
export const offenceLabel = (value: string): string => BAN_OFFENCES.find(offence => offence.value === value)?.label ?? value;

const ruling = z.object({ case_ref: z.string(), offence: z.string(), finding: z.string().nullable(), authority: z.string().nullable(), evidence_ref: z.string().nullable(), decided_at: z.string(), appeal_status: z.string(), expires_at: z.string() });
const row = z.object({
  id: z.string().uuid(), user_id: z.string().uuid(), case_ref: z.string(), matched_on: z.enum(['email', 'phone']), review_priority: z.enum(['standard', 'raised', 'urgent']), state: z.enum(['review', 'not_them', 'no_action', 'restricted']),
  look_due_at: z.string(), expires_at: z.string(), decided_at: z.string().nullable(), created_at: z.string(), overdue: z.boolean(), handle: z.string().nullable(), display_name: z.string().nullable(), asked_at: z.string().nullable(), explanation: z.string().nullable(), explained_at: z.string().nullable(), case: ruling.nullable(),
});
const page = z.object({ enabled: z.boolean(), ready: z.boolean(), accounts: z.array(row), page: z.number(), more: z.boolean() });
export type ReturningAccount = z.infer<typeof row>;
export type ReturningPage = z.infer<typeof page>;
export type ReturningDecision = 'not_them' | 'no_action';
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
  return result.data?.ok === true && result.data.state === decision ? { ok: true, data: true } : { ok: false, uncertain: true, error: 'The decision could not be confirmed. Refresh the list before you try again.' };
}
export async function askReturningAccount(id: string, session: Session): Promise<AdminApiResult<true>> { return clear(await adminPost<{ ok?: unknown }>(`/api/admin/returning-accounts/${encodeURIComponent(id)}/ask`, {}, { session })); }

// ── Cases: which bans may be matched at all ─────────────────────────────────
const safetyCase = z.object({ case_ref: z.string(), subject_user_id: z.string().nullable(), market: z.string(), offence: z.string(), finding: z.string().nullable(), authority: z.string().nullable(), evidence_ref: z.string().nullable(), decided_at: z.string(), expires_at: z.string(), review_due_at: z.string().nullable(), state: z.enum(['proposed', 'active', 'ended']), proposed_by_me: z.boolean(), reviews: z.array(z.object({ at: z.string(), note: z.string() })) });
export type SafetyCase = z.infer<typeof safetyCase>;
const casePage = z.object({ enabled: z.boolean(), cases: z.array(safetyCase), more: z.boolean() });
export async function listSafetyCases(state: 'proposed' | 'active', session: Session): Promise<AdminApiResult<z.infer<typeof casePage>>> {
  const result = await adminGet<unknown>(`/api/admin/safety-cases?state=${state}`, { session }); if (!result.ok) return result;
  const parsed = casePage.safeParse(result.data); return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'The list could not be read.' };
}
export interface NewCase { userId: string; market: string; offence: string; finding: string; authority: string; evidenceRef: string; noticeGivenAt: string }
const clear = (result: AdminApiResult<{ ok?: unknown; caseRef?: unknown }>): AdminApiResult<true> => (!result.ok ? result : result.data?.ok === true || typeof result.data?.caseRef === 'string' ? { ok: true, data: true } : { ok: false, uncertain: true, error: 'It could not be confirmed. Refresh the list before you try again.' });
export const proposeSafetyCase = async (body: NewCase, session: Session): Promise<AdminApiResult<true>> => clear(await adminPost('/api/admin/safety-cases', body, { session }));
export const confirmSafetyCase = async (ref: string, note: string, session: Session): Promise<AdminApiResult<true>> => clear(await adminPost(`/api/admin/safety-cases/${encodeURIComponent(ref)}/confirm`, { note }, { session }));
export const endSafetyCase = async (ref: string, why: 'overturned' | 'mistaken_identity', session: Session): Promise<AdminApiResult<true>> => clear(await adminPost(`/api/admin/safety-cases/${encodeURIComponent(ref)}/end`, { why }, { session }));

// ── Every ban is looked at again after six months ───────────────────────────
const oldBan = z.object({ user_id: z.string().uuid(), handle: z.string().nullable(), reason: z.string().nullable(), banned_at: z.string(), ends_at: z.string().nullable(), last_look: z.string().nullable(), last_note: z.string().nullable() });
export type OldBan = z.infer<typeof oldBan>;
export async function listBansToReview(session: Session): Promise<AdminApiResult<{ enabled: boolean; bans: OldBan[] }>> {
  const result = await adminGet<unknown>('/api/admin/bans-to-review', { session }); if (!result.ok) return result;
  const parsed = z.object({ enabled: z.boolean(), bans: z.array(oldBan) }).safeParse(result.data); return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'The list could not be read.' };
}
export const banStillRight = async (userId: string, note: string, session: Session): Promise<AdminApiResult<true>> => clear(await adminPost(`/api/admin/bans-to-review/${encodeURIComponent(userId)}`, { note }, { session }));
