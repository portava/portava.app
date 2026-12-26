/** The five planned countries: what a member can send, and what the team works on. Everything is switched off on the server until
 * all five countries are confirmed, and then the server says so and these screens show it.
 *
 *   POST /api/safety-review, /api/safety-review/status            without signing in
 *   GET, POST /api/me/privacy-requests                            one's own requests
 *   GET /api/me/safety-restrictions, POST .../object, .../explain one's own restrictions, also while the account is held
 *   /api/admin/market-readiness, safety-restrictions, safety-reviews, privacy-requests, child-safety, legal-holds,
 *   guide-eligibility, account-ending-notices */
import { z } from 'zod';
import { adminGet, adminPost, type AdminApiResult, type AdminRequestOptions } from './adminApi.ts';
import { fetchOwnedApi, ownedApiEndpoint, type OwnedApiContext } from './ownedApiRequest.ts';

type Session = AdminRequestOptions['session'];
export const MARKET_NAMES = { US: 'United States', VN: 'Vietnam', JP: 'Japan', PH: 'Philippines', TH: 'Thailand' } as const;
export type MarketCode = keyof typeof MARKET_NAMES;
const market = z.enum(['US', 'VN', 'JP', 'PH', 'TH']);
async function read<T>(path: string, shape: z.ZodType<T>, session: Session): Promise<AdminApiResult<T>> {
  const result = await adminGet<unknown>(path, { session }); if (!result.ok) return result;
  const parsed = shape.safeParse(result.data); return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'The list could not be read.' };
}

// ── Without signing in ──────────────────────────────────────────────────────
/** Whom to call, for the country that was named. The server sends it with a danger, also while everything else is off. */
const call = z.object({ emergency: z.record(z.unknown()).nullable(), child: z.string().nullable() }).nullish();
export type Call = z.infer<typeof call>;
export const callLines = (numbers: Call): string[] => [...Object.entries(numbers?.emergency ?? {}).flatMap(([who, number]) => (typeof number === 'string' && number ? [`${who[0]!.toUpperCase()}${who.slice(1)}: ${number}`] : [])), ...(numbers?.child ? [`Help for children: ${numbers.child}`] : [])];
const asked = z.object({ received: z.literal(true), reference: z.string(), lookBy: z.string(), decideBy: z.string(), call });
export type Asked = z.infer<typeof asked>;
const where = z.object({ caseNumber: z.string(), features: z.array(z.string()), startsAt: z.string(), endsAt: z.string(), inForce: z.boolean(), reviews: z.array(z.object({ reference: z.string(), received_at: z.string(), look_due_at: z.string(), decide_due_at: z.string(), delay_reason: z.string().nullable(), outcome: z.string().nullable(), outcome_reasons: z.string().nullable(), decided_at: z.string().nullable() })) });
export type ReviewStatus = z.infer<typeof where>;
export type Sent<T> = { ok: true; data: T } | { ok: false; message: string; call?: Call };
export const NOT_SENT = 'It could not be sent. Check your connection and try again.';
/** No login and no owner: somebody who cannot sign in must be able to use it. */
async function send<T>(path: string, body: object, shape: z.ZodType<T>, limitMs = 15_000): Promise<Sent<T>> {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), limitMs);
  try {
    const answer = await fetch(ownedApiEndpoint(path).toString(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: stop.signal }), data = await answer.json().catch(() => null) as { message?: unknown; call?: unknown } | null;
    if (!answer.ok) return { ok: false, message: typeof data?.message === 'string' && answer.status < 500 || answer.status === 503 && typeof data?.message === 'string' ? data!.message as string : NOT_SENT, call: call.safeParse(data?.call).data };
    const parsed = shape.safeParse(data); return parsed.success ? { ok: true, data: parsed.data } : { ok: false, message: 'We did not understand the answer. It may have arrived. Check with your case number before you send it again.' };
  } catch { return { ok: false, message: NOT_SENT }; } finally { clearTimeout(timer); }
}
export const objectToRestriction = (caseNumber: string, code: string, statement: string) => send('/api/safety-review', { caseNumber, code, statement }, asked);
export const askWithoutCase = (kind: 'contact' | 'danger', contact: string, statement: string, country?: MarketCode) => send('/api/safety-review', { kind, contact, statement, ...(country && { market: country }) }, asked);
export const reviewStatus = (caseNumber: string, code: string) => send('/api/safety-review/status', { caseNumber, code }, where);

// ── One's own requests about personal data ──────────────────────────────────
export const REQUEST_KINDS = [
  { value: 'access', label: 'See my data' }, { value: 'correct', label: 'Correct something' }, { value: 'erase', label: 'Delete my data' }, { value: 'object', label: 'Object to how it is used' }, { value: 'restrict', label: 'Limit how it is used' }, { value: 'withdraw_consent', label: 'Withdraw a consent' },
] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number]['value'];
const mine = z.object({ available: z.boolean(), requests: z.array(z.object({ reference: z.string(), kind: z.string(), received_at: z.string(), answer_due_at: z.string(), done_due_at: z.string(), extension_reason: z.string().nullable(), outcome: z.string().nullable(), outcome_reasons: z.string().nullable(), kept: z.array(z.object({ what: z.string(), why: z.string(), until: z.string() })), closed_at: z.string().nullable() })) });
export type MyRequests = z.infer<typeof mine>;
async function own<T>(shape: z.ZodType<T>, context: OwnedApiContext, body?: object, path = '/api/me/privacy-requests'): Promise<Sent<T>> {
  try { const answer = await fetchOwnedApi(path, { ...context, method: body ? 'POST' : 'GET', ...(body && { body }) }), data = await answer.json().catch(() => null); if (!answer.ok) return { ok: false, message: answer.status < 500 && typeof data?.message === 'string' ? data.message : body ? NOT_SENT : 'It could not be loaded. Try again.' }; const parsed = shape.safeParse(data); return parsed.success ? { ok: true, data: parsed.data } : { ok: false, message: body ? 'It may have arrived. Look at the list before you send it again.' : 'It could not be loaded. Try again.' }; }
  catch { return { ok: false, message: body ? 'It may have arrived. Look at the list before you send it again.' : 'It could not be loaded. Try again.' }; }
}
export const myPrivacyRequests = (context: OwnedApiContext) => own(mine, context);
export const sendPrivacyRequest = (kind: RequestKind, statement: string, context: OwnedApiContext) => own(z.object({ reference: z.string(), answerBy: z.string(), doneBy: z.string() }), context, { kind, ...(statement && { statement }) });

// ── One's own restrictions, signed in ───────────────────────────────────────
const told = z.array(z.object({ title: z.string(), body: z.string(), at: z.string() }));
const ownSafety = z.object({ questions: z.array(z.object({ id: z.string().uuid(), askedAt: z.string(), answered: z.boolean(), words: told })),
  restrictions: z.array(z.object({ id: z.string().uuid(), caseNumber: z.string(), startsAt: z.string(), endsAt: z.string(), inForce: z.boolean(), words: told, reviews: z.array(z.object({ reference: z.string(), decide_due_at: z.string(), delay_reason: z.string().nullable(), outcome: z.string().nullable(), outcome_reasons: z.string().nullable() })) })) });
export type OwnSafety = z.infer<typeof ownSafety>;
export const mySafety = (context: OwnedApiContext) => own(ownSafety, context, undefined, '/api/me/safety-restrictions');
export const objectToMine = (id: string, statement: string, context: OwnedApiContext) => own(asked, context, { id, statement }, '/api/me/safety-restrictions/object');
export const answerQuestion = (id: string, statement: string, context: OwnedApiContext) => own(z.object({ ok: z.literal(true) }), context, { id, statement }, '/api/me/safety-restrictions/explain');

// ── The team ────────────────────────────────────────────────────────────────
const readiness = z.object({ status: z.enum(['NO-GO', 'ACTIVE']), features: z.array(z.object({ feature: z.string(), state: z.enum(['on', 'off', 'not_ready', 'unknown']), missing: z.array(z.object({ id: z.string(), market, by: z.enum(['legal', 'provider', 'registration', 'operations']), why: z.string(), what: z.string().nullable() })) })) });
export type Readiness = z.infer<typeof readiness>;
export const marketReadiness = (session: Session) => read('/api/admin/market-readiness', readiness, session);

const review = z.object({ id: z.string().uuid(), reference: z.string(), kind: z.enum(['appeal', 'urgent_check', 'contact', 'danger']), contact: z.string().nullable(), statement: z.string(), market: market.nullable(), received_at: z.string(), look_due_at: z.string(), decide_due_at: z.string(), first_look_at: z.string().nullable(), overdue: z.boolean(), i_imposed_it: z.boolean(),
  restriction: z.object({ id: z.string(), case_number: z.string(), features: z.array(z.string()), reasons: z.string(), facts: z.string(), automation: z.string(), ends_at: z.string(), state: z.string() }).nullable() });
export type SafetyReview = z.infer<typeof review>;
export const openReviews = (session: Session) => read('/api/admin/safety-reviews?state=open', z.object({ enabled: z.boolean(), reviews: z.array(review), more: z.boolean() }), session);
const request = z.object({ id: z.string().uuid(), reference: z.string(), kind: z.string(), market, statement: z.string().nullable(), received_at: z.string(), answer_due_at: z.string(), done_due_at: z.string(), longest_extension_days: z.number(), answered_at: z.string().nullable(), extended_at: z.string().nullable(), overdue: z.boolean() });
export type PrivacyRequest = z.infer<typeof request>;
export const openRequests = (session: Session) => read('/api/admin/privacy-requests', z.object({ enabled: z.boolean(), requests: z.array(request), more: z.boolean() }), session);
const incident = z.object({ id: z.string().uuid(), reference: z.string(), source: z.string(), subject_type: z.string(), state: z.enum(['triage', 'known', 'not_confirmed', 'closed']), danger_now: z.boolean(), opened_at: z.string(), blocked_at: z.string().nullable(), preserved_at: z.string().nullable(), held: z.boolean(), files: z.number(), open_ends: z.array(z.enum(['account', 'files'])), markets: z.array(market),
  duties: z.array(z.object({ duty_id: z.string(), kind: z.enum(['do', 'keep']), due_at: z.string(), ours: z.boolean(), done_at: z.string().nullable(), reference: z.string().nullable(), what: z.string().nullable(), overdue: z.boolean() })) });
export type Incident = z.infer<typeof incident>;
export const openIncidents = (session: Session) => read('/api/admin/child-safety', z.object({ enabled: z.boolean(), incidents: z.array(incident), contacts: z.array(z.object({ market, authority: z.string(), channel: z.string(), checked_on: z.string() })) }), session);

const hold = z.object({ id: z.string().uuid(), table_name: z.string(), record_ids: z.array(z.string()), kind: z.string(), market, legal_reason: z.string(), reference: z.string(), owner_name: z.string(), expires_at: z.string(), review_due_at: z.string(), review_overdue: z.boolean(), files_missing: z.number().nullable(), release_asked: z.boolean(), release_asked_by_me: z.boolean(), release_reason: z.string().nullable() });
export type Hold = z.infer<typeof hold>;
export const legalHolds = (session: Session) => read('/api/admin/legal-holds', z.object({ holds: z.array(hold) }), session);

/** A change of the team. The server says what happened, and only a clear yes counts as one. */
async function change(path: string, body: object, session: Session): Promise<AdminApiResult<true>> {
  const result = await adminPost<Record<string, unknown>>(path, body, { session }); if (!result.ok) return result;
  return result.data && (result.data.ok === true || ['caseNumber', 'id', 'effectiveAt', 'reference'].some(key => ['string', 'number'].includes(typeof result.data![key]))) ? { ok: true, data: true } : { ok: false, uncertain: true, error: 'It could not be confirmed. Refresh the list before you try again.' };
}
const at = encodeURIComponent;
export interface Restrict { userId: string; matchId: string; features: string[]; hours: number; reasons: string; facts: string; corroboration: string; earlierRulingRead: boolean; urgent: boolean }
export const restrictFromMatch = (input: Restrict, session: Session) => change('/api/admin/safety-restrictions', input, session);
export const lookAtReview = (id: string, session: Session) => change(`/api/admin/safety-reviews/${at(id)}/look`, {}, session);
export const answerReview = (id: string, outcome: 'lifted' | 'kept' | 'answered', reasons: string, mistaken: boolean, session: Session) => change(`/api/admin/safety-reviews/${at(id)}/decide`, { outcome, reasons, mistaken }, session);
export const stepRequest = (id: string, body: { step: 'answer' } | { step: 'extend'; days: number; reason: string } | { step: 'close'; outcome: 'done' | 'refused'; reasons: string } | { step: 'close'; outcome: 'partly'; reasons: string; kept: { what: string; why: string; until: string }[] }, session: Session) => change(`/api/admin/privacy-requests/${at(id)}`, body, session);
export const stepIncident = (id: string, body: { step: 'decide'; known: boolean; note: string } | { step: 'done'; duty: string; reference?: string } | { step: 'blocked' } | { step: 'close' } | { step: 'order' } | { step: 'complete'; account_id?: string; nobody?: boolean }, session: Session) => change(`/api/admin/child-safety/${at(id)}`, body, session);
export const preserveIncident = (id: string, evidence: string, session: Session) => change(`/api/admin/child-safety/${at(id)}/preserve`, evidence ? { evidence } : {}, session);
export const openIncident = (body: { subjectType: string; subjectId: string; dangerNow: boolean }, session: Session) => change('/api/admin/child-safety', body, session);
export const stepHold = (id: string, what: 'keep' | 'renew' | 'release', reason: string, days: number | null, session: Session) => change(`/api/admin/legal-holds/${at(id)}`, { what, reason, ...(days && { days }) }, session);
export const copyHoldFiles = (id: string, session: Session) => change(`/api/admin/legal-holds/${at(id)}/copy`, {}, session);
export const placeHold = (body: object, session: Session) => change('/api/admin/legal-holds', body, session);
export const checkBuddy = (body: object, session: Session) => change('/api/admin/guide-eligibility', body, session);
export const giveEndingNotice = (body: object, session: Session) => change('/api/admin/account-ending-notices', body, session);
export const withdrawEndingNotice = (userId: string, session: Session) => change('/api/admin/account-ending-notices/withdraw', { userId }, session);
