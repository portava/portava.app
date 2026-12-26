/** Somebody who was banned and signs up again: a match starts a REVIEW and nothing else.
 *
 * Planning brief of 26 December 2026, questions 1 to 3 and 5. It replaces the rule of the day before, by which a new account
 * began with a low trust score. Now nobody gets a score, a limit or a hold because a contact detail fits: an address or a
 * number can belong to somebody else by now. A person of the team looks, and what they decide is in safetyRestrictions.ts.
 *
 * It runs only when `ban_return_enabled` is on, the database says that everything is confirmed for all five countries, and the
 * key BAN_RETURN_KEY is there. Without one of them nothing here reads or writes anything about a person.
 *
 * WHAT THE MATCHING KNOWS. A keyed code, a case reference, when it ends, and how urgent a look is. Not what the ban was for, not
 * whose it was, and no evidence: that is in safety_cases, which only the team's page reads. The key is on the server and not in
 * the database.
 *
 * WHO IS COMPARED. Accounts whose address or number was confirmed in the last 14 days, whose country is one of the five, and
 * whose objection was not accepted. That an account was compared is forgotten after 30 days.
 *
 * WHAT IT CANNOT DO. A new address together with a new number is not recognised. */
import { createHmac } from 'node:crypto';
import { logger as rootLogger } from '../../lib/logger.js';
import { MATCH_LOOK_HOURS, addHours } from '../../lib/markets/clocks.js';
import { marketOf, type Market } from '../../lib/markets/markets.js';
import { marketFeatureState, type FeatureState } from '../markets/activation.js';

const logger = rootLogger.child({ service: 'returningAccounts' });
export const banReturnState = (sc: any): Promise<FeatureState> => marketFeatureState(sc, 'returning_review');

const MIN_KEY = 32, AT_ONCE = 200, MOST_PAGES = 5;
export type MatchedOn = 'email' | 'phone';
export type Priority = keyof typeof MATCH_LOOK_HOURS;

// ── Codes ───────────────────────────────────────────────────────────────────
/** One address for the ways to write it: capital letters, `+something`, and dots at Gmail. Null when it is none. */
export function plainEmail(email: string | null | undefined): string | null {
  const parts = String(email ?? '').trim().toLowerCase().split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const domain = parts[1] === 'googlemail.com' ? 'gmail.com' : parts[1], box = parts[0].split('+')[0]!, name = domain === 'gmail.com' ? box.replaceAll('.', '') : box;
  return name ? `${name}@${domain}` : null;
}
/** The key, or null. There is no other key to fall back on: with a different one nobody would be recognised any more. */
export const banReturnKey = (env: NodeJS.ProcessEnv = process.env): string | null => ((env.BAN_RETURN_KEY ?? '').length >= MIN_KEY ? env.BAN_RETURN_KEY! : null);
const code = (key: string, kind: MatchedOn, value: string) => createHmac('sha256', key).update(`ban-return:v1:${kind}:${value}`).digest('hex');
export function codesOf(key: string, { email, phone }: { email?: string | null; phone?: string | null }): Partial<Record<MatchedOn, string>> {
  const address = plainEmail(email), number = /^\+[1-9]\d{6,14}$/.test(phone ?? '') ? phone! : null;
  return { ...(address && { email: code(key, 'email', address) }), ...(number && { phone: code(key, 'phone', number) }) };
}

// ── What a match is ─────────────────────────────────────────────────────────
export interface Sign { case_ref: string; kind: MatchedOn; code: string; review_priority: Priority; expires_at: string }
/** One match for each case. An address says more than a number, so when both fit it is the address that is named. */
export function matchesOf(codes: Partial<Record<MatchedOn, string>>, signs: readonly Sign[], now: Date): Sign[] {
  const fits = new Map<string, Sign>();
  for (const sign of signs) if (codes[sign.kind] === sign.code && Date.parse(sign.expires_at) > now.getTime() && fits.get(sign.case_ref)?.kind !== 'email') fits.set(sign.case_ref, sign);
  return [...fits.values()];
}

const must = <T>({ data, error }: { data: T; error: any }, what: string): T => { if (error) throw new Error(`${what}: ${error.message ?? error.code ?? 'database error'}`); return data; };

// ── The job ─────────────────────────────────────────────────────────────────
export interface SweepResult { ran: boolean; why?: 'off' | 'not_ready' | 'no_key'; forgotten: number; signed: number; checked: number; found: number }
/** One look: ends what is over, signs confirmed cases, and compares accounts whose contact details were confirmed lately. */
export async function sweepReturningAccounts(sc: any, { now = new Date(), key = banReturnKey() }: { now?: Date; key?: string | null } = {}): Promise<SweepResult> {
  const result: SweepResult = { ran: false, forgotten: 0, signed: 0, checked: 0, found: 0 };
  const state = await banReturnState(sc);
  if (state !== 'on') return { ...result, why: state === 'not_ready' ? 'not_ready' : 'off' };
  if (!key) return { ...result, why: 'no_key' };
  result.ran = true;
  result.forgotten = must<number>(await sc.rpc('ban_return_forget'), 'what is over');
  let signedAll = false;
  for (let page = 0; page < MOST_PAGES && !signedAll; page++) {
    const cases = must<any[]>(await sc.rpc('ban_return_bans_to_sign', { p_limit: AT_ONCE }), 'confirmed cases');
    const signs = cases.flatMap(each => Object.entries(codesOf(key, each)).map(([kind, value]) => ({ case_ref: each.case_ref, kind, code: value, review_priority: each.review_priority, expires_at: each.expires_at })));
    if (signs.length > 0) must(await sc.from('ban_return_signs').upsert(signs, { onConflict: 'case_ref,kind' }), 'signs');
    result.signed += signs.length;
    // An address that is none gets no sign, and would be asked for again and again.
    signedAll = cases.length < AT_ONCE || signs.length === 0;
  }
  // An account is looked at once for each confirmed detail. So it waits until every case has its signs.
  for (let page = 0; page < MOST_PAGES && signedAll; page++) {
    const accounts = must<any[]>(await sc.rpc('ban_return_accounts_to_check', { p_limit: AT_ONCE }), 'new accounts');
    if (accounts.length === 0) break;
    // Whose country is not known, or is another one, is not compared: nobody has said that it would be allowed there.
    const compared = accounts.map(account => ({ id: account.user_id as string, market: marketOf(account) as Market | null, codes: codesOf(key, account) })).filter(({ market }) => market !== null);
    const asked = [...new Set(compared.flatMap(({ codes }) => Object.values(codes)))], signs: Sign[] = [];
    for (let at = 0; at < asked.length; at += 100) signs.push(...must<Sign[]>(await sc.from('ban_return_signs').select('case_ref, kind, code, review_priority, expires_at').in('code', asked.slice(at, at + 100)), 'signs'));
    const matches = compared.flatMap(({ id, codes }) => matchesOf(codes, signs, now).map(sign => ({ user_id: id, case_ref: sign.case_ref, matched_on: sign.kind, review_priority: sign.review_priority,
      look_due_at: addHours(now, MATCH_LOOK_HOURS[sign.review_priority]).toISOString(), expires_at: sign.expires_at })));
    // A match that was answered stays answered: the same case and the same person are not brought up a second time.
    if (matches.length > 0) result.found += must<any[]>(await sc.from('ban_return_matches').upsert(matches, { onConflict: 'user_id,case_ref', ignoreDuplicates: true }).select('id'), 'matches').length;
    must(await sc.from('ban_return_checks').upsert(accounts.map(({ user_id }) => ({ user_id, checked_at: now.toISOString(), forget_at: addHours(now, 30 * 24 - 1).toISOString() })), { onConflict: 'user_id' }), 'what was looked at');
    result.checked += accounts.length;
    if (accounts.length < AT_ONCE) break;
  }
  if (result.found > 0) logger.info({ found: result.found }, 'returning accounts: somebody of the team has to look');
  return result;
}
