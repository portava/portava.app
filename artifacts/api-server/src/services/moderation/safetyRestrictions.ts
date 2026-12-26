/** What a person of the team decides about somebody, and how that person can object. Planning brief of 26 December 2026,
 * questions 3 and 4.
 *
 * No machine restricts anybody here. A restriction has a person who decided it, reasons, facts, an end, a case number and a code.
 * It is written, carried out and told in one transaction (safety_restriction_impose), and it ends by itself.
 *
 * AN OBJECTION needs the case number and the code, and nobody has to be signed in. Whoever imposed it does not decide about it. */
import { createHash, randomBytes } from 'node:crypto';
import { invalidateUserAuthCache } from '../../lib/hotPathCache.js';
import { reviewDue, type ReviewKind } from '../../lib/markets/clocks.js';
import { MARKET, marketOf, type Market } from '../../lib/markets/markets.js';
import { namesSomebody, restrictionNotice, type RestrictedFeature } from '../../lib/markets/notices.js';
import { marketFeatureState } from '../markets/activation.js';

export const RESTRICTED_FEATURES: readonly RestrictedFeature[] = ['hosting', 'messaging', 'private_plan_access', 'location_plan_join', 'account'];
const upper = (bytes: number) => randomBytes(bytes).toString('hex').toUpperCase();
/** Letters and digits that nobody mixes up when they read them aloud. 12 of them are 58 bits. */
const LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const newCode = (): string => { let out = ''; while (out.length < 12) for (const byte of randomBytes(16)) if (byte < 240 && out.length < 12) out += LETTERS[byte % 30]; return out; };
export const codeFingerprint = (caseNumber: string, code: string): string => createHash('sha256').update(`safety-review:v1:${caseNumber}:${code.toUpperCase().replace(/[^0-9A-Z]/g, '')}`).digest('hex');

export type Refusal = 'off' | 'not_ready' | 'unknown_country' | 'names_somebody' | 'refused' | 'failed';
export type Answer<T> = { ok: true; value: T } | { ok: false; why: Refusal; message: string };
const no = (why: Refusal, message: string): { ok: false; why: Refusal; message: string } => ({ ok: false, why, message });
/** The words of the database for the team. Everything else is a failure, and its text can hold a part of a row. */
const SAYS: ReadonlyArray<[string, string]> = [
  ['restriction_not_allowed', 'You cannot decide this about your own account, and only an administrator can.'], ['match_not_open', 'Somebody has decided about this match already.'],
  ['match_is_not_enough', 'A match alone is not enough. Say what supports it, read the earlier ruling, and hear the person unless it is urgent.'], ['account_already_held', 'This account is held already, for another reason.'],
  ['restriction_needs_second_person', 'Somebody else than the person who decided it has to agree.'], ['restriction_extension_refused', 'Longer needs a reason, and at most 14 days (the whole account: 72 hours).'],
  ['review_needs_second_person', 'Somebody else than the person who decided it has to answer.'], ['review_not_allowed', 'Only an administrator can answer.'], ['review_not_looked_at', 'Somebody has to look at it first.'],
  ['review_delay_refused', 'A new date needs a reason, and it is at most seven days later.'], ['market_feature_not_ready', 'This is switched off until everything is confirmed for all five countries.'],
  ['safety_case_not_allowed', 'You cannot do this about your own account, and only an administrator can.'], ['safety_case_no_ban_in_force', 'There is no ban in force.'], ['safety_case_appeal_open', 'An appeal is open. Decide that first.'],
  ['safety_case_appeal_accepted', 'An appeal was accepted. This ban may not be matched.'], ['safety_case_unclassified', 'What was not found out for certain is not matched.'], ['safety_case_no_notice', 'Say when the person was told about the ban.'],
  ['safety_case_over', 'The period of this ban is over already.'], ['safety_case_needs_second_person', 'Somebody else than the person who proposed it has to confirm it.'], ['match_not_allowed', 'You cannot decide this about your own account, and only an administrator can.'],
  ['safety_cases_one_open', 'There is a case for this ban already.'], ['violates check constraint', 'Something is too short, too long or outside of what is allowed.'],
];
export function said(error: any): { ok: false; why: Refusal; message: string } {
  const text = String(error?.message ?? ''), known = SAYS.find(([word]) => text.includes(word));
  return known ? no(known[0] === 'market_feature_not_ready' ? 'not_ready' : 'refused', known[1]) : no('failed', 'It was not carried out. Nothing has changed. Try again.');
}

export interface Impose { userId: string; by: string; matchId?: string | null; features: RestrictedFeature[]; hours: number; reasons: string; facts: string; urgent: boolean; corroboration?: string; earlierRulingRead?: boolean; personHeard?: boolean }
export async function imposeRestriction(sc: any, input: Impose): Promise<Answer<{ caseNumber: string; endsAt: string }>> {
  const state = await marketFeatureState(sc, 'safety_review');
  if (state !== 'on') return no(state === 'not_ready' ? 'not_ready' : 'off', 'This is switched off until everything is confirmed for all five countries.');
  const { data: person, error } = await sc.from('profiles').select('country_code, home_country, country, preferred_language').eq('id', input.userId).maybeSingle();
  if (error || !person) return no('failed', 'The profile could not be read. Nothing has changed.');
  const market = marketOf(person); if (!market) return no('unknown_country', 'The country of this person is none of the five. Use the ordinary tools.');
  for (const text of [input.reasons, input.facts]) { const found = namesSomebody(text); if (found) return no('names_somebody', `The person reads this. It holds ${found}. Take it out, so that nobody else can be recognised.`); }
  const caseNumber = `RS-${upper(5)}`, secret = newCode(), automation = input.matchId ? 'A machine compared a confirmed contact detail with earlier safety cases and found a match. A person looked at it and decided.' : 'No machine was involved in this decision. A person decided.';
  const until = new Date(Date.now() + input.hours * 3_600_000), notice = restrictionNotice({ features: input.features, reasons: input.reasons, facts: input.facts, automation, until, caseNumber, code: secret, timeZone: MARKET[market].timeZone }, { language: person.preferred_language, market });
  const done = await sc.rpc('safety_restriction_impose', { p: { case_number: caseNumber, code_sha256: codeFingerprint(caseNumber, secret), user_id: input.userId, match_id: input.matchId ?? null, market, features: input.features, hours: input.hours, reasons: input.reasons, facts: input.facts,
    automation, urgent: input.urgent, imposed_by: input.by, title: notice.title, notice: notice.body, corroboration: input.corroboration ?? null, earlier_ruling_read: input.earlierRulingRead ?? false, person_heard: input.personHeard ?? false } });
  invalidateUserAuthCache(input.userId); // whatever came back: a new state counts at once
  return done.error ? said(done.error) : { ok: true, value: { caseNumber, endsAt: done.data.ends_at } };
}
export async function extendRestriction(sc: any, id: string, hours: number, reason: string, by: string): Promise<Answer<{ endsAt: string }>> {
  const { data, error } = await sc.rpc('safety_restriction_extend', { p_id: id, p_hours: hours, p_reason: reason, p_by: by });
  if (error) return said(error); return data ? { ok: true, value: { endsAt: data } } : no('refused', 'This restriction is not in force any more.');
}

// ── Objections and other requests, also from somebody who is signed out ─────
export interface Asked { reference: string; lookBy: string; decideBy: string }
const reference = () => `RV-${upper(5)}`;
async function store(sc: any, kind: ReviewKind, market: Market | null, row: object): Promise<Answer<Asked>> {
  const due = reviewDue(kind, market, new Date()), asked = { reference: reference(), lookBy: due.look.toISOString(), decideBy: due.decide.toISOString() };
  const { error } = await sc.from('safety_reviews').insert({ reference: asked.reference, kind, market, look_due_at: asked.lookBy, decide_due_at: asked.decideBy, ...row });
  if (error?.code === '23505') return no('refused', 'A review is open already.');
  return error ? no('failed', 'It could not be stored. Try again.') : { ok: true, value: asked };
}
const CASE = /^RS-[0-9A-F]{10}$/;
/** The restriction, or null when the number and the code do not fit together. From outside the two reasons look the same. */
async function restrictionOf(sc: any, caseNumber: string, code: string): Promise<{ restriction: any | null; failed: boolean }> {
  const number = caseNumber.trim().toUpperCase(); if (!CASE.test(number)) return { restriction: null, failed: false };
  const { data, error } = await sc.from('safety_restrictions').select('id, case_number, market, features, state, starts_at, ends_at').eq('case_number', number).eq('code_sha256', codeFingerprint(number, code)).maybeSingle();
  return { restriction: data ?? null, failed: Boolean(error) };
}
export type Objection = Answer<Asked> | { ok: false; why: 'no_such_case'; message: string };
export async function objectTo(sc: any, { caseNumber, code, statement }: { caseNumber: string; code: string; statement: string }): Promise<Objection> {
  const { restriction, failed } = await restrictionOf(sc, caseNumber, code);
  if (failed) return no('failed', 'It could not be stored. Try again.');
  if (!restriction) return { ok: false, why: 'no_such_case', message: 'The case number and the code do not fit together.' };
  return store(sc, 'appeal', restriction.market, { restriction_id: restriction.id, statement });
}
/** Without a case number: a number or an address that used to be somebody else's, or danger. It is stored as it was written and
 * never compared with an account, so the answer cannot say whether one exists. */
export const askWithoutCase = (sc: any, { kind, contact, statement, market }: { kind: 'contact' | 'danger'; contact: string; statement: string; market: Market | null }) => store(sc, kind, market, { contact, statement });
export async function statusOf(sc: any, caseNumber: string, code: string): Promise<{ found: false; failed: boolean } | { found: true; status: object }> {
  const { restriction, failed } = await restrictionOf(sc, caseNumber, code); if (!restriction) return { found: false, failed };
  const { data, error } = await sc.from('safety_reviews').select('reference, received_at, look_due_at, decide_due_at, delay_reason, outcome, outcome_reasons, decided_at').eq('restriction_id', restriction.id).order('received_at', { ascending: false }).limit(5);
  if (error) return { found: false, failed: true };
  const over = restriction.state !== 'active' || Date.parse(restriction.ends_at) <= Date.now();
  return { found: true, status: { caseNumber: restriction.case_number, features: restriction.features, startsAt: restriction.starts_at, endsAt: restriction.ends_at, inForce: !over, reviews: data } };
}
export async function decideReview(sc: any, input: { id: string; by: string; outcome: string; reasons: string; mistaken: boolean }): Promise<Answer<null>> {
  const found = namesSomebody(input.reasons); if (found) return no('names_somebody', `The person reads this. It holds ${found}. Take it out, so that nobody else can be recognised.`);
  const { data, error } = await sc.rpc('safety_review_decide', { p_review: input.id, p_by: input.by, p_outcome: input.outcome, p_reasons: input.reasons, p_mistaken: input.mistaken });
  if (error) return said(error); if (data !== true) return no('refused', 'Somebody has answered this already.');
  // A lifted hold has to be over at once, also for a server that remembers the account as held.
  const { data: review } = await sc.from('safety_reviews').select('restriction_id').eq('id', input.id).maybeSingle();
  if (review?.restriction_id) { const { data: row } = await sc.from('safety_restrictions').select('user_id').eq('id', review.restriction_id).maybeSingle(); if (row) invalidateUserAuthCache(row.user_id); }
  return { ok: true, value: null };
}

// ── Before an account ends for good ─────────────────────────────────────────
/** Whether a ban without an end may be set now. Only Thailand asks for a notice before it, and only once this is switched on. */
export async function endingNoticeMissing(sc: any, userId: string): Promise<{ missing: false } | { missing: true; message: string }> {
  if (await marketFeatureState(sc, 'safety_review') !== 'on') return { missing: false };
  const { data: person, error } = await sc.from('profiles').select('country_code, home_country, country').eq('id', userId).maybeSingle();
  if (error) return { missing: true, message: 'The country of this person could not be read. Nothing has changed.' };
  if (marketOf(person) !== 'TH') return { missing: false };
  const { data: notice, error: failed } = await sc.from('account_ending_notices').select('effective_at').eq('user_id', userId).is('withdrawn_at', null).maybeSingle();
  if (failed || !notice) return { missing: true, message: 'In Thailand the person generally hears of it 30 days before. Give the notice first, or name the exception.' };
  return Date.parse(notice.effective_at) <= Date.now() ? { missing: false } : { missing: true, message: `The notice takes effect on ${String(notice.effective_at).slice(0, 10)}. Until then use a temporary restriction.` };
}
