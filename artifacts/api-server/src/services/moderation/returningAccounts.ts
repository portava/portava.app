/** Somebody who was banned and signs up again.
 *
 * The owner decided on 25 December 2026: they begin with a lower trust score, depending on what the ban was for. For the
 * worst offences the team decides first, because other people meet them in person. A lawyer has to agree before this is
 * switched on. It runs only with the switch `ban_return_enabled` AND the key BAN_RETURN_KEY, and the tables come with the
 * migration that seeds the switch off. Without one of them nothing here reads or writes anything.
 *
 * WHAT IS KEPT. For a banned person only: a keyed code of the email address and one of the confirmed phone number, with the
 * kind of offence. The key is on the server and not in the database. The codes go at once when the ban is lifted, and two
 * years after the account is deleted (the database counts, returning_after_ban).
 *
 * HOW IT RUNS. The app signs up with the sign-in service directly, so no route of ours sees that moment. A job looks once a
 * minute at accounts with a confirmed address that nobody has looked at yet, or not since they confirmed a phone number.
 * Every step can be repeated: what stopped halfway stays `new` and is done by the next run.
 *
 * WHAT IT CANNOT DO. A new address together with a new number is not recognised. */
import { createHmac } from 'node:crypto';
import { logger as rootLogger } from '../../lib/logger.js';
import { readFlagState } from '../../lib/featureFlags.js';
import { applyAccountRestriction, recordModerationNotApplied, revokeAccountRestrictions } from '../../lib/accountModeration.js';
import { type BanOffence, isBanOffence } from '../../lib/banOffence.js';
import { logModerationAction } from '../../lib/moderationAudit.js';
import { NotificationService } from '../notifications/NotificationService.js';
import { beginLow, liftLimits, limitMeanwhile, RETURNING, takeBackLowStart } from '../trust/returningStart.js';

const logger = rootLogger.child({ service: 'returningAccounts' });
export const banReturnSwitch = (sc: any) => readFlagState(sc, 'ban_return_enabled');

/** The score somebody begins with. 50 is the middle, and an ordinary new account has none. */
export const START_SCORE: Readonly<Record<BanOffence, number>> = { spam: 40, fake_information: 40, harassment: 25, scam: 25, other: 25, violence: 10, sexual: 10, child_safety: 10 };
/** Nobody comes back from these without the team. */
export const TEAM_FIRST: readonly BanOffence[] = ['violence', 'sexual', 'child_safety'];
const TAKEN_MS = 120_000, MIN_KEY = 32, AT_ONCE = 200, MOST_PAGES = 5;
export type MatchedOn = 'email' | 'phone';
export type MatchState = 'new' | 'started' | 'open' | 'let_in' | 'not_them' | 'kept_out';
export interface ReturnMatch { id: string; user_id: string; offence: BanOffence; matched_on: MatchedOn; state: MatchState; hold: 'none' | 'limited' | 'account'; start_score: number | null; trust_event_id: string | null }
const MATCH = 'id, user_id, offence, matched_on, state, hold, start_score, trust_event_id';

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

// ── What a match leads to ───────────────────────────────────────────────────
interface Sign { user_id: string | null; kind: MatchedOn; code: string; offence: BanOffence; banned_at: string }
/** The sign that counts for this account. Only a ban from before the account was made is a return. An address says more
 * than a number, which can belong to somebody else by now, and of several the worst offence counts. */
export function signThatCounts(account: { user_id: string; signed_up_at: string }, codes: Partial<Record<MatchedOn, string>>, signs: readonly Sign[]): Sign | null {
  const fits = signs.filter(sign => codes[sign.kind] === sign.code && sign.user_id !== account.user_id && Date.parse(sign.banned_at) < Date.parse(account.signed_up_at));
  return fits.sort((a, b) => Number(a.kind === 'phone') - Number(b.kind === 'phone') || START_SCORE[a.offence] - START_SCORE[b.offence])[0] ?? null;
}
/** What happens without the team, and what they find when they look. */
export function planFor({ offence, matched_on }: Pick<ReturnMatch, 'offence' | 'matched_on'>): { start: boolean; hold: ReturnMatch['hold'] } {
  if (TEAM_FIRST.includes(offence)) return { start: false, hold: matched_on === 'email' ? 'account' : 'limited' };
  return { start: matched_on === 'email' && offence !== 'other', hold: 'none' };
}

const must = <T>({ data, error }: { data: T; error: any }, what: string): T => { if (error) throw new Error(`${what}: ${error.message ?? error.code ?? 'database error'}`); return data; };

type Notice = 'started' | 'limited' | 'cleared';
const SAYS: Readonly<Record<Notice, string>> = {
  started: 'We recognised that an earlier account of yours was banned. This account begins with a lower trust score. It rises when things go well. If this is a mistake, you can object.',
  // The number may have been somebody else's. Their ban is not this person's business.
  limited: 'Our team is checking your new account. Until then you cannot host, send messages, or join private or nearby plans. If this takes too long, you can object.',
  cleared: 'Our team has checked your account, and everything is fine. You can use all of Rumazi.',
};
/** Tells them. A notice that is not stored takes nothing back: the score and the objection are there without it. */
async function tell(sc: any, userId: string, matchId: string, notice: Notice, eventId?: string): Promise<void> {
  try {
    await new NotificationService(sc).create({ userId, eventType: 'admin.account_notice', params: { subject: 'About your new account', body: SAYS[notice] }, priority: 'urgent', metadata: { [RETURNING]: notice },
      sourceType: RETURNING, sourceId: `${matchId}:${notice}`, ...(notice !== 'cleared' && { actionUrl: eventId ? `/appeals?targetType=trust_score_event&targetId=${eventId}` : '/appeals' }) });
  } catch (err) { logger.warn({ err, matchId, notice }, 'the notice to a returning account was not stored'); }
}
const lowStart = (sc: any, match: ReturnMatch) => beginLow(sc, { userId: match.user_id, matchId: match.id, score: START_SCORE[match.offence], offence: match.offence });

const HOLDS = ['banned', 'suspended'];
const holdsInForce = async (sc: any, userId: string): Promise<any[]> =>
  must<any[]>(await sc.from('user_account_states').select('state, reason, expires_at').eq('user_id', userId).in('state', HOLDS), 'the holds').filter(row => row.expires_at === null || Date.parse(row.expires_at) > Date.now());
/** The server refuses the account all the same. Only what the app reads directly stays open until its sign-in runs out. */
const lockFailed = (matchId: string, err?: string) => logger.error({ err, matchId }, 'a returning account is closed, and its sign-in could not be locked');
/** Closes the account until the team has decided. Somebody else's hold is left as it is: it closes the account as well. */
async function closeMeanwhile(sc: any, match: ReturnMatch): Promise<void> {
  if ((await holdsInForce(sc, match.user_id)).length > 0) return;
  const said = must<any[]>(await sc.from('moderation_actions').select('id').eq('target_user_id', match.user_id).eq('action_type', 'temporary_suspension').contains('metadata', { returning_match: match.id }).limit(1), 'the audit log');
  if (said.length === 0) {
    const audit = await logModerationAction(sc, match.user_id, null, 'temporary_suspension', RETURNING, { returning_match: match.id });
    if (!audit.ok) throw new Error(`the hold was not recorded: ${audit.error}`);
  }
  const held = await applyAccountRestriction(sc, { userId: match.user_id, kind: 'suspended', reason: RETURNING, expiresAt: null, actorId: null });
  if (!held.ok) throw new Error(`the hold was not set: ${held.error}`);
  if (held.sessionLock === 'failed') lockFailed(match.id, held.sessionLockError);
}
/** Something else than this holds the account as well, so only the team can say what happens. */
export class HeldForMore extends Error {}
async function letGo(sc: any, match: ReturnMatch, by: string): Promise<void> {
  if (match.hold === 'limited') await liftLimits(sc, match.user_id, by);
  if (match.hold !== 'account') return;
  if ((await holdsInForce(sc, match.user_id)).some(row => row.reason !== RETURNING)) throw new HeldForMore('another restriction is in force');
  const lifted = await revokeAccountRestrictions(sc, { userId: match.user_id });
  if (!lifted.ok) throw new Error(`the hold was not lifted: ${lifted.error}`);
  if (lifted.sessionLock === 'failed') throw new Error('the hold was lifted, but sign-in is still locked');
}

/** Does what a new match asks for. A failure leaves it `new`, and the next run goes on. */
export async function carryOutMatch(sc: any, match: ReturnMatch): Promise<MatchState> {
  const plan = planFor(match), eventId = plan.start ? await lowStart(sc, match) : null, state: MatchState = plan.start ? 'started' : 'open';
  if (plan.hold === 'account') await closeMeanwhile(sc, match);
  if (plan.hold === 'limited') await limitMeanwhile(sc, match.user_id);
  const changed = must<any[]>(await sc.from('ban_return_matches').update({ state, hold: plan.hold, ...(eventId && { start_score: START_SCORE[match.offence], trust_event_id: eventId }) }).eq('id', match.id).eq('state', 'new').select('id'), 'the match');
  if (changed.length === 1 && eventId) await tell(sc, match.user_id, match.id, 'started', eventId);
  if (changed.length === 1 && plan.hold === 'limited') await tell(sc, match.user_id, match.id, 'limited');
  return state;
}

// ── The team ────────────────────────────────────────────────────────────────
export const DECISIONS = ['let_in', 'not_them', 'keep_out'] as const;
export type Decision = (typeof DECISIONS)[number];
export type DecisionResult = { ok: true; match: ReturnMatch } | { ok: false; why: 'not_open' | 'held_for_more' | 'failed'; error?: string };
/** `let_in`: with the low score. `not_them`: an ordinary new account. `keep_out`: banned again, for the same offence.
 * Whoever decides takes the match first, so that two people cannot decide differently. It stays open until everything is
 * done. After a failure it is free again at once, and after a server that stopped halfway in two minutes. The audit log is
 * written first and only grows, so a decision that was not carried out gets a second line that says so. */
export async function decideMatch(sc: any, id: string, decision: Decision, by: string, reason: string | null): Promise<DecisionResult> {
  const state: MatchState = decision === 'keep_out' ? 'kept_out' : decision;
  const now = Date.now(), taken = await sc.from('ban_return_matches').update({ decided_by: by, decided_at: new Date(now).toISOString() }).eq('id', id).eq('state', 'open').neq('user_id', by)
    .or(`decided_by.is.null,decided_at.lt.${new Date(now - TAKEN_MS).toISOString()}`).select(MATCH);
  if (taken.error) return { ok: false, why: 'failed', error: String(taken.error.message ?? 'database error') };
  const match = taken.data?.[0] as ReturnMatch | undefined;
  if (!match) return { ok: false, why: 'not_open' };
  const finish = async (start: object = {}) => {
    const done = must<any[]>(await sc.from('ban_return_matches').update({ state, ...('start_score' in start ? { start_score: start.start_score } : {}), ...('trust_event_id' in start ? { trust_event_id: start.trust_event_id } : {}) }).eq('id', id).eq('state', 'open').eq('decided_by', by).select('id'), 'the match');
    if (done.length === 0) throw new Error('somebody else has decided meanwhile');
    return { ok: true as const, match: { ...match, ...start } };
  };
  const action = decision === 'keep_out' ? 'permanent_ban' : `returning_${decision}`; let onlySaid: { auditId: string | null } | null = null;
  try {
    const audit = await logModerationAction(sc, match.user_id, by, action, reason, { returning_match: id, ...(decision === 'keep_out' && { offence: match.offence }) });
    if (!audit.ok) throw new Error(`the decision was not recorded: ${audit.error}`);
    onlySaid = { auditId: audit.id ?? null };
    if (decision === 'keep_out') {
      const banned = await applyAccountRestriction(sc, { userId: match.user_id, kind: 'banned', reason: reason ?? RETURNING, expiresAt: null, actorId: by });
      if (!banned.ok) throw new Error(`the ban was not set: ${banned.error}`);
      onlySaid = null; if (banned.sessionLock === 'failed') lockFailed(id, banned.sessionLockError);
      // They were for the time until now. If the ban is lifted one day, nothing else may be left over.
      if (match.hold === 'limited') await liftLimits(sc, match.user_id, by);
      return await finish();
    }
    // The score comes first: nobody gets in without it.
    const eventId = decision === 'let_in' ? await lowStart(sc, match) : null;
    if (!eventId) await takeBackLowStart(sc, { userId: match.user_id, matchId: id, by });
    await letGo(sc, match, by); onlySaid = null;
    const decided = await finish({ start_score: eventId ? START_SCORE[match.offence] : null, trust_event_id: eventId });
    if (eventId) await tell(sc, match.user_id, id, 'started', eventId);
    else if (match.hold !== 'none') await tell(sc, match.user_id, id, 'cleared');
    return decided;
  } catch (err) {
    await sc.from('ban_return_matches').update({ decided_by: null, decided_at: null }).eq('id', id).eq('state', 'open').eq('decided_by', by);
    const voided = onlySaid ? await recordModerationNotApplied(sc, { userId: match.user_id, actorId: by, actionType: action, auditId: onlySaid.auditId, error: (err as Error).message }) : null;
    if (voided && !voided.ok) logger.error({ err: voided.error, matchId: id, decision }, 'the audit log reads as if a decision about a returning account had been carried out');
    if (err instanceof HeldForMore) return { ok: false, why: 'held_for_more' };
    logger.error({ err, matchId: id, decision }, 'a decision about a returning account was not carried out');
    return { ok: false, why: 'failed', error: (err as Error).message };
  }
}

// ── The job ─────────────────────────────────────────────────────────────────
export interface SweepResult { ran: boolean; why?: 'off' | 'no_key'; forgotten: number; signed: number; checked: number; found: number; done: number; failed: number }
/** One look: forgets what may not be kept, signs new bans, looks at new accounts, and finishes what was found. */
export async function sweepReturningAccounts(sc: any, { now = new Date(), key = banReturnKey() }: { now?: Date; key?: string | null } = {}): Promise<SweepResult> {
  const result: SweepResult = { ran: false, forgotten: 0, signed: 0, checked: 0, found: 0, done: 0, failed: 0 };
  if (await banReturnSwitch(sc) !== 'on') return { ...result, why: 'off' };
  if (!key) return { ...result, why: 'no_key' };
  result.ran = true;
  result.forgotten = must<number>(await sc.rpc('ban_return_forget'), 'what may not be kept');
  let signedAll = false;
  for (let page = 0; page < MOST_PAGES && !signedAll; page++) {
    const bans = must<any[]>(await sc.rpc('ban_return_bans_to_sign', { p_limit: AT_ONCE }), 'new bans');
    const signs = bans.flatMap(ban => Object.entries(codesOf(key, ban)).map(([kind, value]) => ({ user_id: ban.user_id, kind, code: value, offence: isBanOffence(ban.offence) ? ban.offence : 'other', banned_at: ban.banned_at })));
    if (signs.length > 0) must(await sc.from('ban_return_signs').upsert(signs, { onConflict: 'user_id,kind' }), 'signs');
    result.signed += signs.length;
    // An address that is none gets no sign, and would be asked for again and again.
    signedAll = bans.length < AT_ONCE || signs.length === 0;
  }
  // An account is looked at once. So it waits until every ban has its sign: when this is switched on, there can be many.
  for (let page = 0; page < MOST_PAGES && signedAll; page++) {
    const accounts = must<any[]>(await sc.rpc('ban_return_accounts_to_check', { p_limit: AT_ONCE }), 'new accounts');
    if (accounts.length === 0) break;
    const codes = new Map(accounts.map(account => [account.user_id as string, codesOf(key, account)])), asked = [...new Set([...codes.values()].flatMap(each => Object.values(each)))];
    const signs: Sign[] = [];
    for (let at = 0; at < asked.length; at += 100) signs.push(...must<Sign[]>(await sc.from('ban_return_signs').select('user_id, kind, code, offence, banned_at').in('code', asked.slice(at, at + 100)), 'signs'));
    const matches = accounts.flatMap(account => { const sign = signThatCounts(account, codes.get(account.user_id)!, signs); return sign ? [{ user_id: account.user_id, offence: sign.offence, matched_on: sign.kind }] : []; });
    // One match for each account. A second one, by the number, changes nothing about the first.
    if (matches.length > 0) result.found += must<any[]>(await sc.from('ban_return_matches').upsert(matches, { onConflict: 'user_id', ignoreDuplicates: true }).select('id'), 'matches').length;
    must(await sc.from('ban_return_checks').upsert(accounts.map(({ user_id }) => ({ user_id, checked_at: now.toISOString() })), { onConflict: 'user_id' }), 'what was looked at');
    result.checked += accounts.length;
    if (accounts.length < AT_ONCE) break;
  }
  let first: unknown;
  for (const match of must<ReturnMatch[]>(await sc.from('ban_return_matches').select(MATCH).eq('state', 'new').order('created_at', { ascending: true }).limit(AT_ONCE), 'open matches')) {
    try { await carryOutMatch(sc, match); result.done++; }
    catch (err) { result.failed++; first ??= err; }
  }
  if (result.failed > 0) logger.error({ err: first, failed: result.failed }, 'returning accounts were recognised, and what follows was not carried out: the next run tries again');
  return result;
}
