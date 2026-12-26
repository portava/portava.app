/** Questions 1 to 5 of the planning brief on a real database (safety_review.sql, services/moderation/returningAccounts.ts and
 * safetyRestrictions.ts, and their routes). What is there afterwards is read over a connection of its own.
 * Everybody in here is synthetic, and so are the proofs that open the lock. */
import { after, before, beforeEach, describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import adminRouter from '../../routes/admin.js';
import returningRouter from '../../routes/returningAccounts.js';
import safetyRouter, { CASE_HOURLY, CASE_HOURLY_ALL } from '../../routes/safetyReview.js';
import { MARKETS, type Market } from '../../lib/markets/markets.js';
import { codesOf, sweepReturningAccounts } from '../../services/moderation/returningAccounts.js';
import { getRestrictionState } from '../../services/trust/TrustRestrictionService.js';
import { marketWorld, proposalFile } from '../helpers/marketWorld.js';
import { HAVE_DB } from './localDb.js';
import { refused, type Json } from './tableRulingsWorld.js';

const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 60_000 }, run);
const KEY = 'synthetic-key-for-this-test-only-000000', DAY = 86_400_000;
const FINDING = 'SYNTHETIC finding with enough words', LONG = 'SYNTHETIC reasons that are long enough to be read';

describe('PROPOSED: a match is looked at by a person, and a restriction can be objected to', { skip: !HAVE_DB }, () => {
  const w = marketWorld(['market_activation', 'safety_review']), { owner, server, one, all, call, signUp, staff, send, box, number } = w;
  before(async () => { await w.open([adminRouter, returningRouter, safetyRouter]); process.env.BAN_RETURN_KEY = KEY; await w.turnOn('returning_review'); await w.turnOn('safety_review'); });
  after(async () => { delete process.env.BAN_RETURN_KEY; await w.close(); });
  beforeEach(async () => { w.fresh(...Object.values(staff)); await sweep(); });
  const sweep = (over: { now?: Date; key?: string | null } = {}) => sweepReturningAccounts(w.it.bridge.client, over);
  const gone = (id: string) => owner.query('DELETE FROM auth.users WHERE id=$1', [id]);

  async function banned({ offence = 'harassment', daysAgo = 1, ...who }: { offence?: string; daysAgo?: number; email?: string; phone?: string; country?: string } = {}): Promise<string> {
    const id = await signUp({ ...who, at: new Date(Date.now() - 900 * DAY) });
    await owner.query("INSERT INTO public.user_account_states(user_id,state,reason,created_at) VALUES($1,'banned','SYNTHETIC',$2)", [id, new Date(Date.now() - daysAgo * DAY)]);
    void offence; return id;
  }
  const propose = (userId: string, over: Json = {}, as = 'first') => call('POST', '/admin/safety-cases', { userId, market: 'TH', offence: 'harassment', finding: FINDING, authority: 'SYNTHETIC rule', evidenceRef: 'SYNTHETIC-1', noticeGivenAt: new Date(Date.now() - 1000).toISOString(), ...over }, as);
  const confirm = (ref: string, as = 'second', note: string | undefined = LONG) => call('POST', `/admin/safety-cases/${ref}/confirm`, { note }, as);
  /** A ban with a confirmed case, its signs made, and the old account deleted. Then somebody signs up. */
  async function back({ by = 'email', offence = 'harassment', country = 'TH', keep = false }: { by?: 'email' | 'phone' | 'both'; offence?: string; country?: Market; keep?: boolean } = {}) {
    const email = box(), phone = number(), old = await banned({ email, phone, country }), made = await propose(old, { offence, market: country }); assert.equal(made.status, 201, JSON.stringify(made.body));
    const ref = made.body.caseRef as string; assert.equal((await confirm(ref)).status, 200); await sweep(); if (!keep) await gone(old); else await owner.query('UPDATE public.profiles SET phone_e164=NULL, phone_verified_at=NULL WHERE id=$1', [old]); // the number belongs to somebody else now
    const id = await signUp({ ...(by !== 'phone' && { email: keep ? undefined : email }), ...(by !== 'email' && { phone }), country, at: new Date(Date.now() - 1000) }); await sweep(); return { id, old, ref, email, phone };
  }
  const matchOf = (id: string) => one('SELECT * FROM public.safety_matches WHERE user_id=$1', [id]);
  const caseOf = (ref: string) => one('SELECT * FROM public.safety_cases WHERE case_ref=$1', [ref]);
  const signsOf = (ref: string) => all('SELECT * FROM public.safety_match_signs WHERE case_ref=$1 ORDER BY kind', [ref]);
  /** Whether anything at all stands against somebody: a score, a limit, a restriction, a hold, a notice. */
  const against = async (id: string) => (await one(`SELECT (SELECT count(*) FROM public.trust_events WHERE user_id=$1)::int AS events,(SELECT count(*) FROM public.trust_caps WHERE user_id=$1)::int AS caps,(SELECT count(*) FROM public.trust_restrictions WHERE user_id=$1 AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at>now()))::int AS limits,
    (SELECT count(*) FROM public.user_account_states WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>now()))::int AS holds,(SELECT count(*) FROM public.trust_profiles WHERE user_id=$1 AND overall_score IS NOT NULL)::int AS scores,(SELECT count(*) FROM public.notifications WHERE user_id=$1)::int AS notices`, [id]))!;
  const NOTHING = { events: 0, caps: 0, limits: 0, holds: 0, scores: 0, notices: 0 };
  const impose = (userId: string, over: Json = {}, as = 'first') => call('POST', '/admin/safety-restrictions', { userId, features: ['hosting'], hours: 24, reasons: LONG, facts: 'SYNTHETIC facts that are long enough to be read', ...over }, as);
  const FROM_MATCH = { corroboration: 'SYNTHETIC: the photos are the same as before', earlierRulingRead: true };
  const ask = (matchId: string, as = 'first') => call('POST', `/admin/returning-accounts/${matchId}/ask`, {}, as), explain = (id: string, matchId: string, statement = 'SYNTHETIC: I got this number last month') => call('POST', '/me/safety-restrictions/explain', { id: matchId, statement }, id);
  /** The person was asked and has answered. */
  const heard = async (id: string) => { const match = (await matchOf(id))!; assert.equal((await ask(match.id)).status, 200); assert.equal((await explain(id, match.id)).status, 200); return match.id as string; };
  const noticeOf = async (id: string) => (await one("SELECT title,body,action_url FROM public.notifications WHERE user_id=$1 AND source_type='safety_restriction' ORDER BY created_at DESC LIMIT 1", [id]))!;
  /** Restricted, with what the person can read about it. */
  async function restricted(over: Json = {}, who: Parameters<typeof signUp>[0] = {}) {
    const id = await signUp(who), done = await impose(id, over); assert.equal(done.status, 201, JSON.stringify(done.body));
    const notice = await noticeOf(id), code = /Code: ([0-9A-Z]{12})/.exec(notice.body)![1]!; return { id, caseNumber: done.body.caseNumber as string, code, notice, row: (await one('SELECT * FROM public.safety_restrictions WHERE case_number=$1', [done.body.caseNumber]))! };
  }
  const object = (caseNumber: string, code: string, statement = 'SYNTHETIC: this number was somebody else') => call('POST', '/safety-review', { caseNumber, code, statement }, null);
  const reviewOf = (reference: string) => one('SELECT * FROM public.safety_reviews WHERE reference=$1', [reference]);

  // ── 1 and 3: what a match does ────────────────────────────────────────────
  for (const market of MARKETS) it(`${market}: a returning person is matched for a look, and nothing changes for them`, async () => {
    for (const offence of ['spam', 'scam', 'violence', 'child_safety']) for (const by of ['email', 'phone', 'both'] as const) {
      const { id, ref } = await back({ by, offence, country: market }), match = (await matchOf(id))!;
      assert.deepEqual([match.case_ref, match.matched_on, match.state, match.review_priority], [ref, by === 'phone' ? 'phone' : 'email', 'review', offence === 'spam' ? 'standard' : offence === 'scam' ? 'raised' : 'urgent']);
      assert.deepEqual(await against(id), NOTHING, `${offence} ${by}`);
      assert.deepEqual((await getRestrictionState(w.it.bridge.client as any, id)).activeRestrictions, []);
    }
  });
  it('the matching holds a reference, the kind, the end and how urgent, and nothing else', async () => {
    const { ref, email, phone, old } = await back(), signs = await signsOf(ref), codes = codesOf(KEY, { email, phone });
    assert.deepEqual(signs.map(sign => [Object.keys(sign).sort().join(), sign.kind, sign.code]), [['case_ref,code,expires_at,id,kind,review_priority', 'email', codes.email], ['case_ref,code,expires_at,id,kind,review_priority', 'phone', codes.phone]]);
    const matches = await all('SELECT to_jsonb(m)::text AS t FROM public.safety_matches m WHERE case_ref=$1', [ref]);
    for (const text of [JSON.stringify(signs), JSON.stringify(matches)]) for (const word of [email, phone, old, 'harassment', FINDING]) assert.ok(!text.includes(word), `${word} is in ${text}`);
    assert.equal((await caseOf(ref))!.subject_user_id, null, 'the account is gone, and the case leads to nobody');
  });
  it('compares nobody whose address is not confirmed, whose country is unknown or another one, or who objected', async () => {
    const { email, ref } = await back({ keep: true });
    const seen = async (make: () => Promise<string>) => { const id = await make(); await sweep(); const found = await matchOf(id); await gone(id); return found?.case_ref ?? null; };
    await owner.query("UPDATE auth.users SET email='old.'||email WHERE email=$1", [email]); // the address is free again
    assert.equal(await seen(() => signUp({ email })), ref);
    assert.equal(await seen(async () => { const id = await signUp({ email }); await owner.query('UPDATE auth.users SET email_confirmed_at=NULL WHERE id=$1', [id]); return id; }), null, 'not confirmed');
    assert.equal(await seen(async () => { const id = await signUp({ email, phone: number() }); await owner.query('UPDATE auth.users SET email_confirmed_at=NULL WHERE id=$1', [id]); return id; }), null, 'a confirmed number does not confirm the address');
    for (const country of [null, 'FR', 'nowhere']) assert.equal(await seen(() => signUp({ email, country })), null, String(country));
    assert.equal(await seen(async () => { const id = await signUp({ email }); await owner.query('INSERT INTO public.matching_exclusions(user_id) VALUES($1)', [id]); return id; }), null, 'objected');
    assert.equal(await seen(() => signUp({ email, at: new Date(Date.now() - 15 * DAY) })), null, 'confirmed long ago');
  });
  it('forgets after 30 days that somebody was compared, and does not compare them again for that', async () => {
    const id = await signUp(); await sweep(); const row = (await one('SELECT * FROM public.safety_match_checks WHERE user_id=$1', [id]))!; assert.ok(Math.abs(row.forget_at - row.checked_at - 30 * DAY) < 2 * 3_600_000);
    await owner.query("UPDATE auth.users SET email_confirmed_at=now()-interval '31 days' WHERE id=$1", [id]); await owner.query("UPDATE public.safety_match_checks SET checked_at=now()-interval '31 days', forget_at=now()-interval '1 day' WHERE user_id=$1", [id]);
    await sweep(); assert.equal(await one('SELECT 1 FROM public.safety_match_checks WHERE user_id=$1', [id]), undefined);
    await refused(() => owner.query("INSERT INTO public.safety_match_checks(user_id,forget_at) VALUES($1,now()+interval '31 days')", [id]), /safety_match_checks_short/);
  });
  it('does nothing without the switch, the proofs or the key', async () => {
    const { email } = await back({ keep: true }); await owner.query("UPDATE auth.users SET email='old.'||email WHERE email=$1", [email]);
    const id = await signUp({ email });
    assert.deepEqual([(await sweep({ key: null })).why, await matchOf(id)], ['no_key', undefined]);
    await w.command('returning_review', 'stop'); assert.deepEqual([(await sweep()).why, await matchOf(id)], ['not_ready', undefined]);
    assert.equal((await call('GET', '/admin/returning-accounts')).body.enabled, false); assert.equal((await propose(id)).status, 404);
    await w.command('returning_review'); await w.flag('returning_review', false); assert.deepEqual([(await sweep()).why, await matchOf(id)], ['off', undefined]);
    await w.flag('returning_review', true); await sweep(); assert.ok(await matchOf(id));
  });
  it('the team sees the match with its case and answers it once, and nobody decides about themselves', async () => {
    const { id, ref } = await back(), match = (await matchOf(id))!, list = await call('GET', '/admin/returning-accounts'), row = list.body.accounts.find((each: Json) => each.user_id === id);
    assert.deepEqual([row.case.finding, row.case.offence, row.overdue, 'subject_user_id' in row.case], [FINDING, 'harassment', false, false]); assert.equal(row.case.case_ref, ref);
    for (const body of [{ decision: 'let_in', reason: LONG }, { decision: 'not_them', reason: 'short' }, { decision: 'not_them' }]) assert.equal((await call('POST', `/admin/returning-accounts/${match.id}/decide`, body)).status, 400);
    assert.equal((await call('POST', `/admin/returning-accounts/${match.id}/decide`, { decision: 'not_them', reason: LONG }, null)).status, 401);
    await owner.query("UPDATE public.profiles SET role='admin' WHERE id=$1", [id]); w.fresh(id);
    assert.equal((await call('POST', `/admin/returning-accounts/${match.id}/decide`, { decision: 'not_them', reason: LONG }, id)).status, 409); await owner.query("UPDATE public.profiles SET role='user' WHERE id=$1", [id]);
    assert.equal((await call('POST', `/admin/returning-accounts/${match.id}/decide`, { decision: 'not_them', reason: LONG })).status, 200);
    assert.deepEqual([(await matchOf(id))!.state, (await matchOf(id))!.decided_by], ['not_them', staff.first]); assert.deepEqual(await against(id), NOTHING);
    assert.equal((await call('POST', `/admin/returning-accounts/${match.id}/decide`, { decision: 'no_action', reason: LONG }, 'second')).status, 409);
    await owner.query('DELETE FROM public.safety_match_checks WHERE user_id=$1', [id]); await sweep(); assert.equal((await matchOf(id))!.state, 'not_them', 'it is not brought up again');
  });

  // ── 2 and 5: cases and their clock ────────────────────────────────────────
  it('gives a case the clock of its ban, an end by its kind, and a look every six months', async () => {
    for (const [offence, days] of [['spam', 90], ['fake_information', 90], ['harassment', 365], ['scam', 365], ['violence', 730], ['sexual', 730], ['child_safety', 730]] as const) {
      const old = await banned({ daysAgo: 40 }), ref = (await propose(old, { offence })).body.caseRef; assert.ok(ref, offence); assert.equal((await confirm(ref)).status, 200);
      const row = (await caseOf(ref))!, ban = (await one("SELECT created_at FROM public.user_account_states WHERE user_id=$1 AND state='banned'", [old]))!;
      assert.equal(+row.decided_at, +ban.created_at, 'the day of the decision'); assert.ok(Math.abs((row.expires_at - row.decided_at) / DAY - days) <= 1.1, `${offence}: ${(row.expires_at - row.decided_at) / DAY}`);
      assert.ok(row.review_due_at <= row.expires_at && (row.review_due_at - row.reviewed_at) / DAY <= 184.1);
    }
    const old = await banned(), ref = (await propose(old, { days: 10 })).body.caseRef, row = (await caseOf(ref))!; assert.ok(Math.abs((row.expires_at - row.decided_at) / DAY - 10) < 0.1, 'shorter is possible');
  });
  it('deleting the account does not make it longer, and nothing else can', async () => {
    const { ref } = await back({ offence: 'violence' }), row = (await caseOf(ref))!; // back() has deleted the account
    assert.ok((row.expires_at - row.decided_at) / DAY <= 731.1); assert.deepEqual((await signsOf(ref)).map(sign => +sign.expires_at), [+row.expires_at, +row.expires_at]);
    await refused(() => owner.query("UPDATE public.safety_cases SET expires_at=expires_at+interval '1 day' WHERE case_ref=$1", [ref]), /safety_case_clock/); await refused(() => owner.query("UPDATE public.safety_cases SET decided_at=now() WHERE case_ref=$1", [ref]), /safety_case_clock/);
  });
  it('takes an older ban only one by one, in force, classified, told, without an open or accepted appeal, and inside its own time', async () => {
    const appeal = (id: string, state: string) => owner.query("INSERT INTO public.appeals(appellant_id,target_type,target_id,reason,state) VALUES($1,'account_warning',$2,'SYNTHETIC reason',$3)", [id, randomUUID(), state]);
    const no = async (word: RegExp, id: string, over: Json = {}) => { const answer = await propose(id, over); assert.equal(answer.status, 409, JSON.stringify(answer.body)); assert.match(answer.body.message, word); assert.equal(await one('SELECT 1 FROM public.safety_cases WHERE subject_user_id=$1', [id]), undefined); };
    await no(/no ban in force/, await signUp()); await no(/not found out for certain/, await banned(), { offence: 'other' }); await no(/not found out for certain/, await banned(), { offence: 'made_up' });
    await no(/is over already/, await banned({ daysAgo: 400 })); await no(/is over already/, await banned({ daysAgo: 91 }), { offence: 'spam' }); await no(/person was told/, await banned(), { noticeGivenAt: new Date(Date.now() + DAY).toISOString() });
    const open = await banned(); await appeal(open, 'submitted'); await no(/appeal is open/, open); const right = await banned(); await appeal(right, 'approved'); await no(/appeal was accepted/, right);
    const lost = await banned(); await appeal(lost, 'denied'); assert.equal((await caseOf((await propose(lost)).body.caseRef))!.appeal_status, 'appeal_rejected');
    assert.equal((await propose(lost)).status, 409, 'one case for a ban'); await no(/no ban in force|own account/, staff.first!);
    // Nothing takes over all bans at once: a sweep with bans and without cases signs none.
    const before = (await one('SELECT count(*)::int AS n FROM public.safety_match_signs'))!.n; await banned(); await sweep(); assert.equal((await one('SELECT count(*)::int AS n FROM public.safety_match_signs'))!.n, before);
  });
  it('needs a second person, and is not matched before', async () => {
    const old = await banned(), ref = (await propose(old)).body.caseRef; await sweep(); assert.deepEqual(await signsOf(ref), []);
    const same = await confirm(ref, 'first'); assert.equal(same.status, 409); assert.match(same.body.message, /Somebody else/); assert.equal((await caseOf(ref))!.state, 'proposed');
    assert.equal((await confirm(ref)).status, 200); await sweep(); assert.equal((await signsOf(ref)).length, 1); assert.equal((await confirm(ref, 'first')).status, 409, 'and who proposed it does not look at it again alone'); assert.equal((await confirm(ref, 'third', '')).status, 400, 'without a word about it');
    assert.equal((await confirm(ref, 'third', 'SYNTHETIC: looked at it again after a while')).status, 200); assert.deepEqual((await caseOf(ref))!.reviews.map((each: Json) => [each.by, each.note]), [[staff.second, LONG], [staff.third, 'SYNTHETIC: looked at it again after a while']]);
  });
  it('puts together nothing about an account that was deleted before', async () => {
    const old = await banned(), ref = (await propose(old)).body.caseRef; await confirm(ref); await gone(old); await sweep(); assert.deepEqual(await signsOf(ref), []);
  });
  it('an appeal that comes in meanwhile stops the confirmation, what was wrong once is not matched again, and a ban that became shorter ends its case', async () => {
    const appeal = (id: string, state: string) => owner.query("INSERT INTO public.appeals(appellant_id,target_type,target_id,reason,state) VALUES($1,'account_warning',$2,'SYNTHETIC reason',$3)", [id, randomUUID(), state]);
    const old = await banned(), ref = (await propose(old)).body.caseRef; await appeal(old, 'submitted'); const answer = await confirm(ref); assert.equal(answer.status, 409); assert.match(answer.body.message, /appeal is open/); assert.equal((await caseOf(ref))!.state, 'proposed'); await owner.query("UPDATE public.appeals SET state='approved' WHERE appellant_id=$1", [old]); assert.equal((await confirm(ref)).status, 409); assert.equal((await caseOf(ref))!.state, 'ended', 'an accepted one ends it');
    const wrong = await banned(), once = (await propose(wrong)).body.caseRef; await confirm(once); await call('POST', `/admin/safety-cases/${once}/end`, { why: 'mistaken_identity' }); await owner.query("UPDATE public.safety_cases SET ended_at=now()-interval '200 days' WHERE case_ref=$1", [once]); await sweep(); assert.match((await propose(wrong)).body.message, /turned out to be wrong/);
    const { id, old: other, ref: long } = await back({ keep: true, by: 'phone' }), until = new Date(Date.now() + 5 * DAY); await owner.query("UPDATE public.user_account_states SET expires_at=$2 WHERE user_id=$1 AND state='banned'", [other, until]); await gone(other);
    const ends = [(await caseOf(long))!, ...await signsOf(long), (await matchOf(id))!].map(row => +row.expires_at); assert.equal(ends.length, 4); assert.deepEqual([...new Set(ends)], [+until], 'also when the account is gone');
  });
  it('an appeal after the confirmation pauses the matching at once, a denied one lets it go on, an accepted one ends it', async () => {
    const appeal = async (id: string) => (await owner.query("INSERT INTO public.appeals(appellant_id,target_type,target_id,reason,state) VALUES($1,'account_warning',$2,'SYNTHETIC reason','submitted') RETURNING id", [id, randomUUID()])).rows[0].id, decide = (id: string, state: string) => owner.query('UPDATE public.appeals SET state=$2 WHERE id=$1', [id, state]);
    const { id, old, ref } = await back({ keep: true, by: 'phone' }), matchId = await heard(id), first = await appeal(old); assert.deepEqual(await signsOf(ref), []); await sweep(); assert.deepEqual(await signsOf(ref), [], 'the job makes none meanwhile');
    assert.equal((await impose(id, { matchId, ...FROM_MATCH })).status, 409, 'and nothing is decided on it'); await decide(first, 'under_review'); await sweep(); assert.deepEqual(await signsOf(ref), []); await decide(first, 'denied'); await sweep(); assert.ok((await signsOf(ref)).length > 0, 'it goes on');
    await decide(await appeal(old), 'approved'); assert.deepEqual([(await caseOf(ref))!.state, (await matchOf(id))!.state, (await signsOf(ref)).length], ['ended', 'ended', 0]);
  });
  for (const [how, run] of Object.entries({
    'the ban is lifted': (ref: string, old: string) => call('POST', `/admin/users/${old}/restore`, { reason: 'SYNTHETIC' }).then(answer => assert.equal(answer.status, 200, JSON.stringify(answer.body))),
    'the ban is lifted by a server whose clock is ahead': (ref: string, old: string) => owner.query("UPDATE public.user_account_states SET expires_at=now()+interval '3 seconds' WHERE user_id=$1 AND state='banned'", [old]).then(() => void ref),
    'the ban ran out by itself': async (ref: string, old: string) => { await owner.query("ALTER TABLE public.user_account_states DISABLE TRIGGER safety_ban_lifted"); await owner.query("UPDATE public.user_account_states SET expires_at=now()-interval '1 second' WHERE user_id=$1", [old]); await owner.query("ALTER TABLE public.user_account_states ENABLE TRIGGER safety_ban_lifted"); void ref; await sweep(); },
    'the ruling is overturned': (ref: string) => call('POST', `/admin/safety-cases/${ref}/end`, { why: 'overturned' }).then(answer => assert.equal(answer.status, 200)),
    'it was somebody else': (ref: string) => call('POST', `/admin/safety-cases/${ref}/end`, { why: 'mistaken_identity' }).then(answer => assert.equal(answer.status, 200)),
    'its time is over': async (ref: string) => { await owner.query("ALTER TABLE public.safety_cases DISABLE TRIGGER safety_case_clock"); await owner.query("UPDATE public.safety_cases SET decided_at=now()-interval '20 days', expires_at=now()-interval '1 second' WHERE case_ref=$1", [ref]); await owner.query("ALTER TABLE public.safety_cases ENABLE TRIGGER safety_case_clock"); await sweep(); },
    'nobody looked again in time': async (ref: string) => { await owner.query("UPDATE public.safety_cases SET reviewed_at=now()-interval '7 months', review_due_at=now()-interval '1 month' WHERE case_ref=$1", [ref]); await sweep(); },
  })) it(`when ${how}, the signs, the match and every restriction from it are gone in the same moment`, async () => {
    const { id, old, ref, phone } = await back({ by: 'phone', keep: true }), match = (await matchOf(id))!;
    const done = await impose(id, { matchId: match.id, features: ['hosting', 'account'], urgent: true, ...FROM_MATCH }); assert.equal(done.status, 201, JSON.stringify(done.body));
    assert.deepEqual([(await against(id)).limits, (await against(id)).holds, (await matchOf(id))!.state], [1, 1, 'restricted']);
    await run(ref, old);
    assert.deepEqual([(await signsOf(ref)).length, (await matchOf(id))!.state, (await caseOf(ref))!.state], [0, 'ended', 'ended']); const now = await against(id); assert.deepEqual([now.limits, now.holds], [0, 0]);
    assert.deepEqual((await getRestrictionState(w.it.bridge.client as any, id)).activeRestrictions, [], 'asked the way every feature asks');
    await refused(() => owner.query("UPDATE public.safety_cases SET state='active' WHERE case_ref=$1", [ref]), /safety_case_is_over|violates/);
    await owner.query('UPDATE public.profiles SET phone_e164=NULL, phone_verified_at=NULL WHERE id=$1', [id]); const later = await signUp({ phone }); await sweep(); assert.equal(await matchOf(later), undefined, 'nobody is matched with it any more');
  });
  it('30 days after its end a case keeps no words, after 180 days nothing, and an open objection keeps both', async () => {
    const { id, ref } = await back(), age = (days: number) => owner.query("UPDATE public.safety_cases SET ended_at=now()-make_interval(days=>$2) WHERE case_ref=$1", [ref, days]);
    const done = await impose(id, { matchId: await heard(id), ...FROM_MATCH }), notice = await noticeOf(id), code = /Code: (\w+)/.exec(notice.body)![1]!, asked = await object(done.body.caseNumber, code); assert.equal(asked.status, 201);
    await call('POST', `/admin/safety-cases/${ref}/end`, { why: 'overturned' }); await age(200); await sweep(); assert.equal((await caseOf(ref))!.finding, FINDING, 'the objection is open');
    const review = (await reviewOf(asked.body.reference))!; assert.equal((await call('POST', `/admin/safety-reviews/${review.id}/decide`, { outcome: 'kept', reasons: LONG }, 'second')).status, 200);
    await age(29); await sweep(); assert.equal((await caseOf(ref))!.finding, FINDING); await age(31); await sweep(); const row = (await caseOf(ref))!; assert.deepEqual([row.finding, row.authority, row.evidence_ref], [null, null, null]);
    await age(181); await sweep(); assert.deepEqual([(await caseOf(ref))!.ended_why, (await caseOf(ref))!.reviews], ['overturned', []], 'that it was wrong is remembered, without a word, as long as the ban could have been matched');
    await owner.query("UPDATE public.safety_cases SET expires_at=decided_at+interval '1 second' WHERE case_ref=$1", [ref]); await sweep(); assert.equal(await caseOf(ref), undefined);
  });

  // ── 3 and 4: restrictions ─────────────────────────────────────────────────
  it('a match alone restricts nobody: it needs support, the earlier ruling, and the person unless it is urgent', async () => {
    const { id } = await back({ by: 'phone' }), matchId = (await matchOf(id))!.id;
    for (const over of [{}, { corroboration: 'too short', earlierRulingRead: true }, { ...FROM_MATCH, earlierRulingRead: false }]) { const answer = await impose(id, { matchId, ...over }); assert.equal(answer.status, 409); assert.match(answer.body.message, /A match alone is not enough/); }
    const unheard = await impose(id, { matchId, ...FROM_MATCH }); assert.equal(unheard.status, 409); assert.match(unheard.body.message, /Ask the person first/); assert.deepEqual([(await matchOf(id))!.state, await against(id)], ['review', NOTHING]);
    assert.equal((await impose(id, { matchId, ...FROM_MATCH, urgent: true })).status, 201); assert.equal((await matchOf(id))!.state, 'restricted');
    assert.equal((await impose(await signUp(), { matchId, ...FROM_MATCH })).status, 409, 'the match of somebody else');
  });
  it('asks the person first: they hear that nothing has changed, answer in their own words, or have 72 hours', async () => {
    const { id } = await back({ by: 'phone', country: 'PH' }), matchId = (await matchOf(id))!.id, mine = async () => (await call('GET', '/me/safety-restrictions', undefined, id)).body;
    assert.equal((await explain(id, matchId)).status, 409, 'nobody has asked'); assert.deepEqual((await mine()).questions, []); assert.equal((await ask(matchId)).status, 200); assert.equal((await ask(matchId, 'second')).status, 409, 'once');
    const question = (await mine()).questions[0]; assert.deepEqual([question.id, question.answered], [matchId, false]); assert.match(question.words[0].body, /Nothing has changed for you/); assert.deepEqual({ ...await against(id), notices: 0 }, NOTHING, 'being asked is no penalty');
    assert.equal((await impose(id, { matchId, ...FROM_MATCH })).status, 409, 'asked, and still inside the 72 hours'); assert.equal((await explain(await signUp(), matchId)).status, 409, 'somebody else'); assert.equal((await explain(id, matchId)).status, 200);
    const seen = (await call('GET', '/admin/returning-accounts')).body.accounts.find((each: Json) => each.id === matchId); assert.equal(seen.explanation, 'SYNTHETIC: I got this number last month'); assert.equal((await impose(id, { matchId, ...FROM_MATCH })).status, 201);
    const { id: silent } = await back({ by: 'phone' }), other = (await matchOf(silent))!.id; await ask(other); await owner.query("UPDATE public.safety_matches SET asked_at=now()-interval '73 hours' WHERE id=$1", [other]); assert.equal((await impose(silent, { matchId: other, ...FROM_MATCH })).status, 201, 'who says nothing cannot stop it for ever');
  });
  it('somebody whose whole account is held can still read why, with number and code, and object without the code', async () => {
    const { id, caseNumber, code, row } = await restricted({ features: ['account'], urgent: true }, { country: 'JP', language: 'ja' }); w.fresh(id);
    const mine = await call('GET', '/me/safety-restrictions', undefined, id); assert.equal(mine.status, 200, JSON.stringify(mine.body));
    const own = mine.body.restrictions[0]; assert.deepEqual([own.caseNumber, own.inForce, own.reasons, own.features], [caseNumber, true, LONG, ['account']]); assert.ok(own.words[0].body.includes(code)); for (const secret of [staff.first!, 'imposed_by', 'code_sha256']) assert.ok(!JSON.stringify(mine.body).includes(secret), secret);
    assert.equal((await call('POST', '/me/safety-restrictions/object', { id: row.id, statement: LONG }, await signUp())).status, 409, 'somebody else'); assert.equal((await call('POST', '/me/safety-restrictions/object', { id: row.id, statement: LONG }, id)).status, 201);
    assert.equal((await call('GET', '/me/safety-restrictions', undefined, id)).body.restrictions[0].reviews.length, 1); assert.deepEqual((await call('GET', '/me/safety-restrictions', undefined, await signUp())).body, { restrictions: [], questions: [] });
  });
  it('an urgent one is looked at by a second person within a day, also when nobody objects', async () => {
    const { id, row } = await restricted({ urgent: true }), check = async () => (await one("SELECT * FROM public.safety_reviews WHERE restriction_id=$1 AND kind='urgent_check'", [row.id]))!, open = await check(); assert.ok(Math.abs(open.look_due_at - open.received_at - DAY) < 1000);
    const decide = (as: string, outcome = 'kept') => call('POST', `/admin/safety-reviews/${open.id}/decide`, { outcome, reasons: LONG }, as); assert.equal((await decide('first')).status, 409, 'not who decided it'); assert.equal((await decide('second')).status, 200); assert.equal((await against(id)).notices, 1, 'nothing new for the person');
    const calm = await restricted(); assert.equal(await one('SELECT 1 FROM public.safety_reviews WHERE restriction_id=$1', [calm.row.id]), undefined);
    const wrong = await restricted({ urgent: true }), asked = await object(wrong.caseNumber, wrong.code), its = (await one("SELECT id FROM public.safety_reviews WHERE restriction_id=$1 AND kind='urgent_check'", [wrong.row.id]))!; assert.equal(asked.status, 201, 'and the person can object beside it');
    assert.equal((await call('POST', `/admin/safety-reviews/${its.id}/decide`, { outcome: 'lifted', reasons: LONG }, 'second')).status, 200); assert.equal((await reviewOf(asked.body.reference))!.outcome, 'lifted', 'the objection is answered with it'); assert.deepEqual([(await against(wrong.id)).limits, (await against(wrong.id)).notices], [0, 2]);
  });
  it('an open match has to be named, so that nobody leaves out the question to the person', async () => {
    const { id } = await back({ by: 'phone' }), around = await impose(id); assert.equal(around.status, 409); assert.match(around.body.message, /open match about this person/); assert.equal((await impose(id, { urgent: true })).status, 409, 'also when it is urgent'); assert.deepEqual(await against(id), NOTHING);
    await call('POST', `/admin/returning-accounts/${(await matchOf(id))!.id}/decide`, { decision: 'not_them', reason: LONG }); assert.equal((await impose(id)).status, 201, 'once it is answered it stands in nobody\'s way');
  });
  it('what was lifted on a second look is not decided again by the next person, except when it is urgent', async () => {
    const { id, caseNumber, code } = await restricted(), review = (await reviewOf((await object(caseNumber, code)).body.reference))!; assert.equal((await call('POST', `/admin/safety-reviews/${review.id}/decide`, { outcome: 'lifted', reasons: LONG }, 'second')).status, 200);
    for (const as of ['first', 'second', 'third']) { const again = await impose(id, {}, as); assert.equal(again.status, 409, as); assert.match(again.body.message, /lifted on a second look/); } assert.equal((await impose(id, { urgent: true }, 'first')).status, 409, 'not by who decided it the first time'); assert.equal((await impose(id, { features: ['messaging'] })).status, 201, 'another feature');
    assert.equal((await impose(id, { urgent: true }, 'third')).status, 201); assert.ok(await one("SELECT 1 FROM public.safety_reviews v JOIN public.safety_restrictions r ON r.id=v.restriction_id WHERE r.user_id=$1 AND v.kind='urgent_check' AND v.outcome IS NULL", [id]), 'and a second person looks at it within a day');
  });
  it('nobody makes it longer by deciding it again, and there is an end in all', async () => {
    const { id, row } = await restricted({ hours: 336 }); assert.equal((await impose(id)).status, 409, 'while it is in force'); await owner.query("SELECT public.safety_restriction_end($1,'expired',NULL)", [row.id]);
    const again = await impose(id); assert.equal(again.status, 409); assert.match(again.body.message, /Somebody else/); assert.equal((await impose(id, { features: ['messaging'] })).status, 201, 'another feature is another decision'); assert.equal((await impose(id, {}, 'second')).status, 201);
    await owner.query("UPDATE public.safety_restrictions SET starts_at=now()-interval '80 days', first_end=now()-interval '70 days', ends_at=now()-interval '1 day', state='expired', ended_at=now()-interval '1 day' WHERE user_id=$1 AND 'hosting'=ANY(features) AND imposed_by=$2", [id, staff.second]); const most = await impose(id, { hours: 336 }, 'third'); assert.equal(most.status, 409); assert.match(most.body.message, /at most 90 days/);
    const held = await restricted({ features: ['account'], hours: 72, urgent: true }); await owner.query("UPDATE public.safety_restrictions SET starts_at=now()-interval '13 days', first_end=now()-interval '11 days' WHERE id=$1", [held.row.id]); assert.match((await call('POST', `/admin/safety-restrictions/${held.row.id}/extend`, { hours: 72, reason: LONG }, 'second')).body.message, /14 for the whole account/);
  });
  it('making it longer is told to the person, brings back nothing that was ended, and who agreed to it does not judge it', async () => {
    const { id, row, caseNumber, code } = await restricted({ features: ['account'], urgent: true }), extend = (as: string, reason = LONG) => call('POST', `/admin/safety-restrictions/${row.id}/extend`, { hours: 24, reason }, as);
    assert.equal((await extend('second', 'Because @the_reporter said that it goes on')).status, 409); assert.equal((await extend('second')).status, 200); const told = (await noticeOf(id)); assert.ok(told.body.includes(LONG) && told.body.includes(caseNumber) && !told.body.includes(code)); assert.match(told.title, /lasts longer/);
    const review = (await reviewOf((await object(caseNumber, code)).body.reference))!; assert.equal((await call('POST', `/admin/safety-reviews/${review.id}/decide`, { outcome: 'kept', reasons: LONG }, 'second')).status, 409);
    assert.equal((await call('POST', `/admin/users/${id}/restore`, { reason: 'SYNTHETIC' })).status, 200); assert.equal((await against(id)).holds, 0); const back = await extend('third'); assert.equal(back.status, 409); assert.match(back.body.message, /ended in another way/); assert.equal((await against(id)).holds, 0, 'and it stays ended');
  });
  it('nothing hangs on a case that ends in the same moment, and nothing new on one that is over', async () => {
    const { id, ref } = await back({ by: 'phone', keep: true }), matchId = await heard(id), deciding = await server.connect(), sign = (await signsOf(ref))[0]!;
    try {
      await deciding.query('BEGIN'); await deciding.query('SELECT public.safety_restriction_impose($1::jsonb)', [JSON.stringify({ case_number: 'RS-0000000001', code_sha256: '0'.repeat(64), user_id: id, match_id: matchId, market: 'TH', features: ['hosting'], hours: 24, reasons: LONG, facts: LONG, automation: LONG, imposed_by: staff.first, title: 'SYNTHETIC', notice: 'SYNTHETIC', corroboration: LONG, earlier_ruling_read: true })]);
      const ending = owner.query("SELECT public.safety_case_end($1,'mistaken_identity')", [ref]); await new Promise(done => setTimeout(done, 300)); await deciding.query('COMMIT'); await ending;
    } finally { deciding.release(); }
    assert.deepEqual([(await caseOf(ref))!.state, (await against(id)).limits, (await matchOf(id))!.state], ['ended', 0, 'ended']); const late = await signUp();
    await owner.query("INSERT INTO public.safety_match_signs(case_ref,kind,code,review_priority,expires_at) VALUES($1,'phone',$2,'raised',now()+interval '1 day')", [ref, sign.code]); await owner.query("INSERT INTO public.safety_matches(user_id,case_ref,matched_on,review_priority,look_due_at,expires_at) VALUES($1,$2,'phone','raised',now(),now()+interval '1 day')", [late, ref]);
    assert.deepEqual([(await signsOf(ref)).length, await matchOf(late)], [0, undefined], 'the job was a moment too late'); assert.equal((await impose(id, { matchId, ...FROM_MATCH, urgent: true }, 'second')).status, 409);
  });
  for (const [market, words] of Object.entries({ US: /temporarily paused/, VN: /tạm dừng/, JP: /一時的に停止/, PH: /Pansamantala/, TH: /หยุดชั่วคราว/ })) it(`${market}: the person hears in the same moment what, why, which facts, what a machine did, until when, and how to object`, async () => {
    const { id, notice, caseNumber, row } = await restricted({ features: ['hosting', 'messaging'] }, { country: market, language: { US: 'en', VN: 'vi', JP: 'ja', PH: 'fil', TH: 'th' }[market] });
    assert.match(notice.body, words); for (const part of ['We temporarily paused: hosting, sending messages', LONG, 'SYNTHETIC facts', 'No machine was involved', 'your posts are not boosted either', 'Until: ', caseNumber, 'Request review', 'within 24 hours', 'when you are signed out']) assert.ok(notice.body.includes(part), part);
    assert.equal(notice.action_url, `/safety-review?case=${caseNumber}`); assert.equal(row.market, market); assert.equal((await against(id)).limits, 2);
    const told = (await one("SELECT created_at FROM public.notifications WHERE user_id=$1 AND source_type='safety_restriction'", [id]))!; assert.ok(told.created_at <= row.starts_at, 'not later than the restriction');
    assert.deepEqual((await getRestrictionState(w.it.bridge.client as any, id)).activeRestrictions.sort(), ['hosting', 'messaging']);
  });
  it('is decided by an administrator about somebody else, for a short time, with reasons that lead to nobody', async () => {
    const id = await signUp(), stays = async (status: number, over: Json, as = 'first', who = id) => { const answer = await impose(who, over, as); assert.equal(answer.status, status, JSON.stringify([over, answer.body])); assert.deepEqual(await against(who), NOTHING); return answer.body.message as string; };
    await stays(403, {}, await signUp()); await owner.query("UPDATE public.profiles SET country_code='TH' WHERE id=$1", [staff.first]); assert.match(await stays(409, {}, 'first', staff.first), /own account/); await stays(409, {}, 'first', await signUp({ country: 'FR' }));
    await stays(400, { hours: 337 }); await stays(400, { hours: 0 }); await stays(400, { features: [] }); await stays(400, { features: ['everything'] }); await stays(400, { reasons: 'short' }); await stays(409, { features: ['account'], hours: 24 }); await stays(409, { features: ['account'], hours: 73, urgent: true });
    for (const [text, what] of [['Reported by @somebody_else, who is known', /a handle/], ['Written to someone@example.invalid earlier', /an email address/], [`About account ${randomUUID()} from before`, /number of an account/], ['The number +44 7911 123456 was used', /a phone number/], ['See https://example.invalid/report', /a link/]] as const) assert.match(await stays(409, { facts: text }), what);
    await owner.query("UPDATE public.profiles SET role='user' WHERE id=$1", [staff.third]); await refused(() => send('SELECT public.safety_restriction_impose($1::jsonb)', [JSON.stringify({ user_id: id, imposed_by: staff.third })]), /restriction_not_allowed/); await owner.query("UPDATE public.profiles SET role='admin' WHERE id=$1", [staff.third]);
    await refused(() => send('SELECT public.safety_restriction_impose($1::jsonb)', [JSON.stringify({ user_id: id })]), /restriction_not_allowed/); // no machine
  });
  it('leaves nothing behind when one step fails: no restriction without its notice', async () => {
    const id = await signUp(); await owner.query("CREATE FUNCTION public.synthetic_no() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic outage'; END$$; CREATE TRIGGER synthetic_no BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.synthetic_no()");
    try { assert.equal((await impose(id)).status, 500); } finally { await owner.query('DROP TRIGGER synthetic_no ON public.notifications; DROP FUNCTION public.synthetic_no()'); }
    assert.deepEqual(await against(id), NOTHING); assert.equal(await one('SELECT 1 FROM public.safety_restrictions WHERE user_id=$1', [id]), undefined);
    await owner.query("INSERT INTO public.user_account_states(user_id,state,reason) VALUES($1,'suspended','another reason')", [id]); assert.equal((await impose(id, { features: ['account'], urgent: true })).status, 409); assert.equal((await one("SELECT reason FROM public.user_account_states WHERE user_id=$1", [id]))!.reason, 'another reason');
  });
  it('ends by itself, and is longer only with somebody else, a reason and a limit', async () => {
    const { id, row } = await restricted(), extend = (body: Json, as = 'second') => call('POST', `/admin/safety-restrictions/${row.id}/extend`, body, as), REASON = { hours: 48, reason: LONG };
    assert.equal((await extend(REASON, 'first')).status, 409); assert.equal((await extend({ hours: 48, reason: 'short' })).status, 400); assert.equal((await extend({ hours: 337, reason: LONG })).status, 400);
    assert.equal((await extend(REASON)).status, 200); assert.equal((await extend(REASON)).status, 409, 'the same person a second time'); const now = (await one('SELECT * FROM public.safety_restrictions WHERE id=$1', [row.id]))!; assert.equal(now.ends_at - row.ends_at, 48 * 3_600_000);
    assert.equal(+(await one('SELECT expires_at FROM public.trust_restrictions WHERE user_id=$1', [id]))!.expires_at, +now.ends_at);
    await owner.query("UPDATE public.safety_restrictions SET starts_at=now()-interval '4 days', first_end=now()-interval '3 days', ends_at=now()-interval '1 second' WHERE id=$1", [row.id]); await owner.query("UPDATE public.trust_restrictions SET expires_at=now()-interval '1 second' WHERE user_id=$1", [id]);
    assert.deepEqual((await getRestrictionState(w.it.bridge.client as any, id)).activeRestrictions, [], 'before any job has run'); assert.equal((await extend(REASON, 'third')).status, 409); await sweep(); assert.equal((await one('SELECT state FROM public.safety_restrictions WHERE id=$1', [row.id]))!.state, 'expired');
    await refused(() => owner.query("UPDATE public.safety_restrictions SET ends_at=starts_at+interval '91 days' WHERE id=$1", [row.id]), /safety_restrictions_longest/);
  });

  // ── 4: objections ─────────────────────────────────────────────────────────
  it('somebody who is signed out objects with the case number and the code, hears at once until when, and sees where it stands', async () => {
    const { id, caseNumber, code } = await restricted({ features: ['account'], urgent: true }), before = Date.now(), asked = await object(caseNumber.toLowerCase(), `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase());
    assert.equal(asked.status, 201, JSON.stringify(asked.body)); assert.equal(asked.body.received, true); assert.ok(Math.abs(Date.parse(asked.body.lookBy) - before - 24 * 3_600_000) < 5000); assert.ok(Math.abs(Date.parse(asked.body.decideBy) - before - 72 * 3_600_000) < 5000);
    const where = await call('POST', '/safety-review/status', { caseNumber, code }, null); assert.deepEqual([where.status, where.body.inForce, where.body.reviews.length, where.body.reviews[0].outcome], [200, true, 1, null]); for (const secret of [id, staff.first!, LONG]) assert.ok(!JSON.stringify(where.body).includes(secret));
    assert.equal((await object(caseNumber, code)).status, 409, 'one at a time');
  });
  it('a wrong number and a wrong code look the same, and a code is guessed ten times an hour at most', async () => {
    const { caseNumber, code } = await restricted(), wrong = await object(caseNumber, 'AAAAAAAAAAAA'), none = await object('RS-0000000000', code); assert.deepEqual([wrong.status, wrong.body], [404, wrong.body]); assert.deepEqual(wrong.body, none.body); assert.equal(none.status, 404);
    const from = (address: string, secret: string) => call('POST', '/safety-review/status', { caseNumber, code: secret }, null, address);
    for (let tries = 0; tries < CASE_HOURLY; tries++) assert.equal((await from('203.0.113.7', 'AAAAAAAAAAAA')).status, 404); assert.equal((await from('203.0.113.7', code)).status, 429); assert.equal((await from('198.51.100.9', code)).status, 200, 'the person is somewhere else, and is not shut out');
    let refusedAt = 0; for (let tries = 0; tries < CASE_HOURLY_ALL && refusedAt === 0; tries++) if ((await from(`198.51.${tries % 250}.20`, 'AAAAAAAAAAAA')).status === 429) refusedAt = tries; assert.ok(refusedAt > CASE_HOURLY_ALL / 2, `all together have an end too: ${refusedAt}`); assert.equal((await one('SELECT count(*)::int AS n FROM public.safety_reviews v JOIN public.safety_restrictions r ON r.id=v.restriction_id WHERE r.case_number=$1', [caseNumber]))!.n, 0);
    const stored = JSON.stringify(await one('SELECT * FROM public.safety_restrictions WHERE case_number=$1', [caseNumber])); assert.ok(!stored.includes(code), 'the code itself is not stored beside the case');
  });
  it('somebody without a case number is heard, about a number that used to be somebody else\'s and about danger, and learns nothing about any account', async () => {
    const { email } = await back(), ask = (body: Json) => call('POST', '/safety-review', body, null), words = { statement: 'SYNTHETIC: this address was somebody else', kind: 'contact' };
    const known = await ask({ ...words, contact: email }), unknown = await ask({ ...words, contact: box() }); assert.deepEqual([known.status, Object.keys(known.body).sort()], [201, ['decideBy', 'lookBy', 'received', 'reference']]); assert.deepEqual([unknown.status, Object.keys(unknown.body).sort()], [known.status, Object.keys(known.body).sort()]);
    const danger = await ask({ kind: 'danger', contact: box(), statement: 'SYNTHETIC: somebody is in danger', market: 'VN' }); assert.equal(danger.body.call.child, '111'); assert.equal(danger.body.call.emergency.police, '113'); const row = (await reviewOf(danger.body.reference))!; assert.equal(row.look_due_at - row.received_at < 3_601_000, true);
    await w.flag('safety_review', false); const off = await ask({ kind: 'danger', contact: box(), statement: 'SYNTHETIC: somebody is in danger', market: 'TH' }); await w.flag('safety_review', true); assert.deepEqual([off.status, off.body.call.emergency.police], [503, '191']);
  });
  it('an objection is taken, answered and lifted also after a stop', async () => {
    const { id, caseNumber, code } = await restricted(); await w.command('safety_review', 'stop'); await w.flag('safety_review', false);
    try {
      assert.equal((await impose(await signUp())).status, 404, 'nothing new'); const asked = await object(caseNumber, code); assert.equal(asked.status, 201);
      assert.equal((await call('POST', `/admin/safety-reviews/${(await reviewOf(asked.body.reference))!.id}/decide`, { outcome: 'lifted', reasons: LONG }, 'second')).status, 200); assert.equal((await against(id)).limits, 0);
    } finally { await w.command('safety_review'); await w.flag('safety_review', true); }
  });
  it('is answered by somebody else than who decided it, with reasons, and "lifted" lifts it at once', async () => {
    const { id, ref } = await back({ keep: true, by: 'phone' }), match = (await matchOf(id))!, done = await impose(id, { matchId: match.id, features: ['messaging', 'account'], urgent: true, ...FROM_MATCH }), code = /Code: (\w+)/.exec((await noticeOf(id)).body)![1]!;
    const review = (await reviewOf((await object(done.body.caseNumber, code)).body.reference))!, decide = (body: Json, as: string) => call('POST', `/admin/safety-reviews/${review.id}/decide`, body, as);
    assert.equal((await decide({ outcome: 'lifted', reasons: LONG }, 'first')).status, 409); assert.equal((await decide({ outcome: 'lifted', reasons: 'short' }, 'second')).status, 400); assert.equal((await decide({ outcome: 'answered', reasons: LONG }, 'second')).status, 409); assert.equal((await decide({ outcome: 'lifted', reasons: `Because of @the_reporter and what they said` }, 'second')).status, 409);
    assert.deepEqual([(await reviewOf(review.reference))!.outcome, (await against(id)).limits], [null, 1]);
    assert.equal((await decide({ outcome: 'lifted', reasons: LONG, mistaken: true }, 'second')).status, 200); const now = await against(id); assert.deepEqual([now.limits, now.holds, (await matchOf(id))!.state], [0, 0, 'not_them']);
    const told = (await one("SELECT body FROM public.notifications WHERE user_id=$1 AND source_type='safety_review'", [id]))!; assert.equal(told.body, LONG); assert.equal((await decide({ outcome: 'kept', reasons: LONG }, 'third')).status, 409);
    await sweep(); assert.equal((await matchOf(id))!.state, 'not_them'); assert.equal((await caseOf(ref))!.state, 'active', 'the case about the other person stays');
  });
  it('is late for everybody to see, and gets a new date only after a look, from somebody else, with a reason, for a week at most', async () => {
    const { caseNumber, code } = await restricted({ hours: 300 }), review = (await reviewOf((await object(caseNumber, code)).body.reference))!, delay = (body: Json, as: string) => call('POST', `/admin/safety-reviews/${review.id}/delay`, body, as);
    const until = (days: number) => ({ until: new Date(+review.decide_due_at + days * DAY).toISOString(), reason: LONG }), numbers = async () => (await one('SELECT public.safety_review_numbers() AS n'))!.n, was = (await numbers()).reviews_overdue;
    assert.equal((await delay(until(2), 'third')).status, 409, 'nobody has looked'); assert.equal((await call('POST', `/admin/safety-reviews/${review.id}/look`, {}, 'second')).status, 200); assert.equal((await call('POST', `/admin/safety-reviews/${review.id}/look`, {}, 'third')).status, 409);
    for (const as of ['second', 'first']) assert.equal((await delay(until(2), as)).status, 409, as); assert.equal((await delay(until(8), 'third')).status, 409); assert.equal((await delay({ ...until(2), reason: 'short' }, 'third')).status, 400); assert.equal((await delay(until(2), 'third')).status, 200);
    const now = (await reviewOf(review.reference))!; assert.deepEqual([now.decide_due_at - review.decide_due_at, now.delay_approved_by], [2 * DAY, staff.third]); assert.match((await one("SELECT body FROM public.notifications WHERE source_type='safety_review' AND source_id=$1", [review.id]))!.body, /We now aim to decide by .* Why: SYNTHETIC/); assert.equal((await delay({ ...until(3), reason: 'Because @the_reporter is on holiday' }, 'third')).status, 409);
    assert.equal((await delay(until(9), 'third')).status, 200); assert.equal((await delay(until(15), 'third')).status, 409, 'never more than 17 days in all');
    await owner.query("UPDATE public.safety_reviews SET decide_due_at=now()-interval '1 minute' WHERE id=$1", [review.id]); const row = (await call('GET', '/admin/safety-reviews', undefined, 'second')).body.reviews.find((each: Json) => each.id === review.id); assert.equal(row.overdue, true); assert.equal((await numbers()).reviews_overdue, was + 1);
  });
  it('counts wrong matches, accepted objections and what ran out without an answer', async () => {
    const numbers = async () => (await one('SELECT public.safety_review_numbers() AS n'))!.n, was = await numbers();
    const { caseNumber, code, row } = await restricted(); await object(caseNumber, code); await owner.query("UPDATE public.safety_restrictions SET starts_at=now()-interval '4 days', first_end=now()-interval '3 days', ends_at=now()-interval '1 second' WHERE id=$1", [row.id]); await sweep();
    const { id } = await back(); await call('POST', `/admin/returning-accounts/${(await matchOf(id))!.id}/decide`, { decision: 'not_them', reason: LONG });
    const now = await numbers(); assert.deepEqual([now.ran_out_without_decision - was.ran_out_without_decision, now.wrong_matches - was.wrong_matches, now.matches - was.matches], [1, 1, 1]);
  });

  it('every ban is looked at again after six months, by somebody else than who set it, with words, and stays in force until then', async () => {
    const fresh = await banned({ daysAgo: 100 }), old = await banned({ daysAgo: 200 }), own = await banned({ daysAgo: 210 }), list = async (as = 'first') => (await call('GET', '/admin/bans-to-review', undefined, as)).body.bans.map((ban: Json) => ban.user_id), look = (id: string, as = 'second', note: string | undefined = LONG) => call('POST', `/admin/bans-to-review/${id}`, { note }, as), late = async () => (await one('SELECT public.safety_review_numbers() AS n'))!.n.bans_overdue;
    await owner.query("UPDATE public.user_account_states SET set_by=$2 WHERE user_id=$1", [own, staff.second]); const seen = await list(); assert.ok(seen.indexOf(own) >= 0 && seen.indexOf(own) < seen.indexOf(old) && !seen.includes(fresh)); const was = await late();
    assert.equal((await look(old, 'second', 'short')).status, 400); assert.equal((await look(own)).status, 409, 'who set it'); assert.equal((await look(await signUp())).status, 409); assert.equal((await look(old)).status, 200); assert.ok(!(await list()).includes(old)); assert.equal(await late(), was - 1); assert.equal((await against(old)).holds, 1, 'it is still in force');
    await owner.query("UPDATE public.ban_reviews SET reviewed_at=now()-interval '7 months' WHERE user_id=$1", [old]); assert.ok((await list()).includes(old), 'and again'); assert.equal((await call('POST', `/admin/users/${old}/restore`, { reason: 'SYNTHETIC' })).status, 200); assert.ok(!(await list()).includes(old), 'lifted'); await w.flag('safety_review', false); assert.deepEqual((await call('GET', '/admin/bans-to-review')).body, { enabled: false, bans: [] }); await w.flag('safety_review', true);
  });

  // ── Before an account ends for good ───────────────────────────────────────
  it('Thailand: no ban for good without 30 days of notice or a named exception. Elsewhere, and while it is off, as before', async () => {
    const ban = (id: string) => call('POST', `/admin/users/${id}/ban`, { reason: 'SYNTHETIC' }), other = (id: string) => call('PATCH', `/admin/users/${id}/moderation-action`, { action_type: 'permanent_ban', reason: 'SYNTHETIC' }), held = async (id: string) => (await against(id)).holds;
    const notice = (userId: string, over: Json = {}) => call('POST', '/admin/account-ending-notices', { userId, reasons: LONG, days: 30, ...over });
    const thai = await signUp({ country: 'TH' }), first = await ban(thai); assert.equal(first.status, 409, JSON.stringify(first.body)); assert.match(first.body.message, /30 days/); assert.equal((await other(thai)).status, 409); assert.equal(await held(thai), 0);
    assert.equal((await notice(thai, { days: 29 })).status, 409); assert.equal((await notice(thai)).status, 201); assert.match((await one("SELECT body FROM public.notifications WHERE user_id=$1", [thai]))!.body, /Your account ends on .*object/); assert.equal((await ban(thai)).status, 409, 'not before the day'); assert.equal(await held(thai), 0);
    await owner.query("UPDATE public.account_ending_notices SET notified_at=now()-interval '31 days', effective_at=now()-interval '1 day', expires_at=now()+interval '1 day' WHERE user_id=$1", [thai]); assert.equal((await ban(thai)).status, 200); assert.equal(await held(thai), 1);
    const serious = await signUp({ country: 'TH' }); assert.equal((await notice(serious, { days: 0, exception: 'SYNTHETIC: a serious violation that the terms name' })).status, 201); await owner.query("UPDATE public.account_ending_notices SET notified_at=now()-interval '2 minutes', effective_at=now()-interval '1 minute', expires_at=now()+interval '1 day' WHERE user_id=$1", [serious]); assert.equal((await ban(serious)).status, 200);
    for (const country of ['US', 'VN', 'JP', 'PH', 'FR', null]) assert.equal((await ban(await signUp({ country }))).status, 200, String(country));
    await w.flag('safety_review', false); assert.equal((await ban(await signUp({ country: 'TH' }))).status, 200); await w.flag('safety_review', true);
  });

  it('Thailand: the country is the one of the profile, a notice does not stand for ever, and a suspension without an end needs one too', async () => {
    const thai = await signUp({ country: 'TH' }), notice = (over: Json = {}) => call('POST', '/admin/account-ending-notices', { userId: thai, reasons: LONG, days: 30, ...over }), suspend = (body: Json) => call('POST', `/admin/users/${thai}/suspend`, { reason: 'SYNTHETIC', ...body }), holds = async () => (await against(thai)).holds;
    assert.equal((await notice({ market: 'US', days: 0 })).status, 409, 'a country in the request changes nothing'); assert.equal((await suspend({})).status, 409); assert.equal((await call('PATCH', `/admin/users/${thai}/moderation-action`, { action_type: 'temporary_suspension', reason: 'SYNTHETIC' })).status, 409); assert.equal(await holds(), 0);
    await owner.query("UPDATE public.profiles SET country_code='US' WHERE id=$1", [thai]); assert.equal((await notice({ days: 0 })).status, 201); await owner.query("UPDATE public.profiles SET country_code='TH' WHERE id=$1", [thai]); await owner.query("UPDATE public.account_ending_notices SET notified_at=now()-interval '2 minutes', effective_at=now()-interval '1 minute', expires_at=now()+interval '1 day' WHERE user_id=$1", [thai]);
    assert.equal((await suspend({})).status, 409, 'a notice for another country is none'); assert.equal((await notice()).status, 409, 'one at a time'); assert.equal((await call('POST', '/admin/account-ending-notices/withdraw', { userId: thai })).status, 200); assert.equal((await call('POST', '/admin/account-ending-notices/withdraw', { userId: thai })).status, 409);
    assert.equal((await notice()).status, 201); await owner.query("UPDATE public.account_ending_notices SET notified_at=now()-interval '62 days', effective_at=now()-interval '31 days', expires_at=now()-interval '1 day' WHERE user_id=$1 AND withdrawn_at IS NULL", [thai]); assert.equal((await suspend({})).status, 409, 'its time is over'); assert.equal((await notice()).status, 201, 'a new one takes its place'); assert.equal(await holds(), 0);
    assert.equal((await suspend({ expires_at: new Date(Date.now() + DAY).toISOString() })).status, 200, 'with an end it is a suspension');
  });

  // ── The file itself ───────────────────────────────────────────────────────
  it('is for the server alone, and the server changes cases and restrictions only through the functions', async () => {
    const tables = ['safety_cases', 'safety_match_signs', 'safety_matches', 'safety_match_checks', 'matching_exclusions', 'safety_restrictions', 'safety_reviews', 'account_ending_notices', 'ban_reviews'];
    for (const role of ['anon', 'authenticated']) { for (const table of tables) await refused(() => send(`SELECT count(*) FROM public.${table}`, [], role), /permission denied/); await refused(() => send('SELECT public.safety_review_numbers()', [], role), /permission denied/); await refused(() => send("SELECT public.safety_case_end('SC-000000000000','lifted')", [], role), /permission denied/); }
    for (const sql of ["UPDATE public.safety_cases SET state='active'", "UPDATE public.safety_restrictions SET ends_at=now()", "INSERT INTO public.safety_restrictions(case_number) VALUES('x')", "UPDATE public.safety_reviews SET outcome='kept'", "UPDATE public.safety_matches SET state='restricted'", 'DELETE FROM public.safety_reviews', "SELECT public.safety_restriction_end(gen_random_uuid(),'lifted',NULL)"]) await refused(() => send(sql), /permission denied/);
  });
  it('takes nothing out while both features are stopped, and still ends what is over', async () => {
    const { ref } = await back({ keep: true }), { row } = await restricted(); await owner.query("UPDATE public.safety_cases SET expires_at=decided_at+interval '1 second', review_due_at=now() WHERE case_ref=$1", [ref]); await owner.query("UPDATE public.safety_restrictions SET starts_at=now()-interval '2 days', first_end=now()-interval '1 day', ends_at=now()-interval '1 day' WHERE id=$1", [row.id]); const id = await signUp(); await owner.query("INSERT INTO public.safety_match_checks(user_id,checked_at,forget_at) VALUES($1,now()-interval '30 days',now()-interval '1 second')", [id]);
    for (const feature of ['returning_review', 'safety_review'] as const) await w.command(feature, 'stop'); await send('SELECT public.safety_forget()'); assert.deepEqual([(await caseOf(ref))!.state, (await one('SELECT state FROM public.safety_restrictions WHERE id=$1', [row.id]))!.state], ['ended', 'expired']); assert.ok(await one('SELECT 1 FROM public.safety_match_checks WHERE user_id=$1', [id]));
    for (const feature of ['returning_review', 'safety_review'] as const) await w.command(feature); await send('SELECT public.safety_forget()'); assert.equal(await one('SELECT 1 FROM public.safety_match_checks WHERE user_id=$1', [id]), undefined);
  });
  it('applies twice without a change, refuses to go while somebody waits, and leaves 4422 as it was', async () => {
    const was = await w.catalog(); await owner.query(proposalFile('safety_review')); assert.deepEqual(await w.catalog(), was);
    for (const feature of ['returning_review', 'safety_review'] as const) await w.flag(feature, false);
    await refused(() => owner.query(proposalFile('safety_review.rollback')), /in force or an appeal is open/); await owner.query('ROLLBACK');
    await owner.query("UPDATE public.safety_reviews SET outcome=CASE WHEN restriction_id IS NOT NULL THEN 'kept' ELSE 'answered' END, outcome_reasons='SYNTHETIC reasons that are long enough', decided_at=now() WHERE outcome IS NULL; SELECT public.safety_restriction_end(id,'lifted',NULL) FROM public.safety_restrictions WHERE state='active'");
    await owner.query(proposalFile('safety_review.rollback')); await owner.query((await import('node:fs')).readFileSync(new URL('../../migrations/4422_returning_after_ban.sql', import.meta.url), 'utf8')); await owner.query(proposalFile('market_activation.rollback'));
    // The rights that this copy gives a client on everything new are the only difference.
    const plain = (lines: string[]) => lines.map(line => line.replace(/\{.*\}/, '')).sort(); assert.deepEqual(plain(await w.catalog()), plain(w.it.pristine));
  });
  it('does not start where the tables of 4422 hold a row, and loses none of it', async () => {
    await owner.query(proposalFile('market_activation')); await owner.query("INSERT INTO public.ban_return_signs(code,kind,offence,banned_at,keep_until) VALUES(repeat('a',64),'email','spam',now(),now()+interval '1 day')");
    await refused(() => owner.query(proposalFile('safety_review')), /4422 holds rows/); await owner.query('ROLLBACK'); assert.equal((await owner.query('SELECT count(*)::int AS n FROM public.ban_return_signs')).rows[0].n, 1);
  });
});
