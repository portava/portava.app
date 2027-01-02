/** PROPOSED: somebody who was banned signs up again (4422_returning_after_ban.sql, services/moderation/returningAccounts.ts).
 *
 * The real functions of the server on a throwaway copy of the real schema. Only the sign-in service is a fake, which
 * remembers who it locked. What is there afterwards is read over a connection of its own, and never from an answer. */
import { after, before, beforeEach, describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type pg from 'pg';

import { _setTestClient } from '../../lib/http.js';
import { _setTestServiceClient } from '../../lib/supabase.js';
import adminRouter from '../../routes/admin.js';
import returningRouter from '../../routes/returningAccounts.js';
import { resolveAppeal } from '../../services/appeals/resolveAppeal.js';
import { codesOf, plainEmail, START_SCORE, sweepReturningAccounts } from '../../services/moderation/returningAccounts.js';
import { recordTrustEvent } from '../../services/trust/TrustEventService.js';
import { recalculateTrustScore } from '../../services/trust/TrustScoreService.js';
import { HAVE_DB } from './localDb.js';
import { lit, makeBridge, type Bridge } from './postgrestSqlBridge.js';
import { refused, tableRulingsWorld, type Json } from './tableRulingsWorld.js';

const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 60_000 }, run);
const file = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const UP = file('../../migrations/4422_returning_after_ban.sql'), DOWN = file('../../../../../db/rollback/2026-12-25-4422-returning-after-ban-rollback.sql'), KEY = 'synthetic-key-for-this-test-only-000000';
const YEARS_2 = 2 * 365.25 * 86_400_000;
type Offence = keyof typeof START_SCORE;

describe('PROPOSED: a banned person signs up again', { skip: !HAVE_DB }, () => {
  const { owner, server, witness, operator, open, close, unchanged, changing, rowsOf, catalog } = tableRulingsWorld([]);
  let bridge: Bridge, http: Server, url: string, pristine: string[];
  const locks = new Map<string, string>(), tokens: Record<string, string> = {}; let noLock = false;
  const one = async (sql: string, values: unknown[] = []): Promise<Json | undefined> => (await witness.query(sql, values)).rows[0];
  const all = async (sql: string, values: unknown[] = []): Promise<Json[]> => (await witness.query(sql, values)).rows;

  before(async () => {
    await open(); await owner.query(DOWN); pristine = await catalog(); // it is there once it has a number
    // As at the provider: whatever is made there can be reached by a client until the migration says otherwise.
    for (const what of ['ALL ON TABLES', 'EXECUTE ON FUNCTIONS']) await owner.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ${what} TO anon, authenticated`);
    await owner.query(UP);
    bridge = makeBridge({
      query: async sql => (await owner.query(sql)).rows,
      async request(statements, role, claims) {
        const client = await server.connect();
        try {
          await client.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let out: any; for (const statement of statements) { out = await client.query(statement); if (Array.isArray(out)) out = out.at(-1); }
          await client.query('COMMIT'); const value = (out as pg.QueryResult)?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof value === 'string' ? value : JSON.stringify(value ?? null);
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      },
    }, { url: 'https://returning.invalid', tokens: () => tokens });
    bridge.client.auth.admin.updateUserById = async (id: string, change: { ban_duration: string }) => { if (noLock) return { data: null, error: { message: 'synthetic outage' } }; locks.set(id, change.ban_duration); return { data: {}, error: null }; };
    _setTestClient(bridge.client, true); _setTestServiceClient(bridge.client); tokens.admin = operator; process.env.BAN_RETURN_KEY = KEY;
    const app = express(); app.use(express.json()); app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {} }; next(); }); app.use('/api', adminRouter, returningRouter);
    http = await new Promise(up => { const s = app.listen(0, '127.0.0.1', () => up(s)); }); url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api`;
  });
  after(async () => { http?.close(); http?.closeAllConnections(); _setTestClient(null, false); _setTestServiceClient(null); delete process.env.BAN_RETURN_KEY; await close(); });
  beforeEach(async () => {
    bridge.faults.length = 0; noLock = false;
    await owner.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('trust_engine_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    await switched(true); await sweep(); // nobody of an earlier test is left over
  });

  const switched = (on: boolean) => owner.query("UPDATE public.feature_flags SET enabled=$1 WHERE flag='ban_return_enabled'", [on]);
  const sweep = (over: { now?: Date; key?: string | null } = {}) => sweepReturningAccounts(bridge.client, over);
  const box = () => `someone.${randomBytes(6).toString('hex')}`, number = () => `+4479${Math.floor(1e7 + Math.random() * 8.9e7)}`;
  /** A confirmed address and, if named, a confirmed number. A few seconds ago, unless `at` says when. */
  async function signUp({ email = `${box()}@example.invalid`, phone, at = new Date(Date.now() - 2_000) }: { email?: string; phone?: string; at?: Date } = {}): Promise<string> {
    const id = randomUUID();
    await owner.query('INSERT INTO auth.users(id,email,email_confirmed_at,created_at) VALUES($1,$2,$3,$3)', [id, email, at]);
    await owner.query("INSERT INTO public.profiles(id,handle,name) VALUES($1,$2,'Synthetic') ON CONFLICT(id) DO NOTHING", [id, `s_${id.slice(0, 8)}`]);
    if (phone) await confirmPhone(id, phone); return id;
  }
  const confirmPhone = (id: string, phone: string) => owner.query('UPDATE public.profiles SET phone_e164=$2, phone_verified_at=now() WHERE id=$1', [id, phone]);
  const call = async (method: string, path: string, body?: Json, token = 'admin') => {
    const answer = await fetch(url + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    return { status: answer.status, body: await answer.json() as any };
  };
  /** Banned by the team an hour ago, through the real route. */
  async function banned(offence: Offence | null, who: { email?: string; phone?: string } = {}): Promise<string> {
    const id = await signUp({ ...who, at: new Date(Date.now() - 86_400_000) });
    const answer = await call('POST', `/admin/users/${id}/ban`, { reason: 'Synthetic', ...(offence && { offence }) }); assert.equal(answer.status, 200, JSON.stringify(answer.body));
    // The route charges the old account after it has answered. This is the last thing it writes.
    for (let tries = 0; !(await one('SELECT 1 FROM public.trust_admin_actions WHERE target_user=$1', [id])); tries++) { assert.ok(tries < 200, 'the ban was not charged'); await new Promise(done => setTimeout(done, 10)); }
    await owner.query("UPDATE public.user_account_states SET created_at=now()-interval '1 hour' WHERE user_id=$1", [id]); return id;
  }
  /** The account is gone for good, and with it everything that has a key on it. */
  const gone = (id: string) => owner.query('DELETE FROM auth.users WHERE id=$1', [id]);
  /** Banned, recognised as such, deleted, and there again. */
  async function back(offence: Offence | null, by: 'email' | 'phone' | 'both' = 'email') {
    const email = `${box()}@example.invalid`, phone = number(), old = await banned(offence, { email, phone });
    await sweep(); await gone(old);
    const id = await signUp({ ...(by !== 'phone' && { email }), ...(by !== 'email' && { phone }) }); return { id, old, email, phone };
  }
  const matchOf = (id: string) => one('SELECT * FROM public.ban_return_matches WHERE user_id=$1', [id]);
  const scoreOf = async (id: string) => { const row = await one('SELECT overall_score FROM public.trust_profiles WHERE user_id=$1', [id]); return row?.overall_score == null ? null : Number(row.overall_score); };
  const eventsOf = (id: string) => all("SELECT * FROM public.trust_events WHERE user_id=$1 AND event_type='returning_after_ban' ORDER BY created_at", [id]);
  const capsOf = (id: string) => all('SELECT * FROM public.trust_caps WHERE user_id=$1 AND lifted_at IS NULL', [id]);
  const limitsOf = async (id: string) => (await all('SELECT restriction_type FROM public.trust_restrictions WHERE user_id=$1 AND lifted_at IS NULL ORDER BY 1', [id])).map(row => row.restriction_type);
  const heldOf = async (id: string) => (await all('SELECT state FROM public.user_account_states WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>now()) ORDER BY 1', [id])).map(row => row.state);
  const noticesOf = (id: string) => all('SELECT body, action_url FROM public.notifications WHERE user_id=$1 ORDER BY created_at', [id]);
  /** What the audit log says about them, and which line another one takes back. */
  const saidOf = async (id: string) => { const lines = await all('SELECT id, action_type, metadata FROM public.moderation_actions WHERE target_user_id=$1 ORDER BY created_at, action_type', [id]); return lines.map(line => [line.action_type, lines.find(other => other.id === line.metadata?.voids_action_id)?.action_type ?? null]); };
  const decide = (id: string, decision: string) => matchOf(id).then(match => call('POST', `/admin/returning-accounts/${match!.id}/decide`, { decision, reason: 'Synthetic' }));

  // ── What is installed ─────────────────────────────────────────────────────
  it('applies twice, and is taken back to exactly what was there, but not while it is switched on', async () => {
    const there = await catalog(); await owner.query(UP); assert.deepEqual(await catalog(), there);
    await refused(() => owner.query(DOWN), /ROLLBACK REFUSED.*Turn it off first/); await owner.query('ROLLBACK'); assert.deepEqual(await catalog(), there);
    await switched(false); await owner.query(DOWN); assert.deepEqual(await catalog(), pristine); assert.equal(await one("SELECT 1 FROM public.feature_flags WHERE flag='ban_return_enabled'"), undefined);
    await owner.query(UP); assert.deepEqual(await catalog(), there); assert.equal((await one("SELECT enabled FROM public.feature_flags WHERE flag='ban_return_enabled'"))!.enabled, false, 'it comes switched off');
  });
  it('is for the server alone', async () => {
    for (const role of ['anon', 'authenticated']) for (const sql of ['SELECT * FROM public.ban_return_signs', 'SELECT * FROM public.ban_return_matches', 'SELECT * FROM public.ban_return_checks', 'SELECT * FROM public.ban_return_bans_to_sign(1)', 'SELECT * FROM public.ban_return_accounts_to_check(1)', 'SELECT public.ban_return_forget()']) {
      const client = await owner.connect();
      try { await client.query(`BEGIN; SET LOCAL ROLE ${role}`); await refused(() => client.query(sql), /permission denied/, '42501'); } finally { await client.query('ROLLBACK'); client.release(); }
    }
  });

  // ── Switched off ──────────────────────────────────────────────────────────
  it('does nothing at all while it is switched off, or while its key is missing', async () => {
    const { email } = await back('spam'); await switched(false);
    await banned('scam'); await signUp({ email: email.replace('@', '+again@') });
    await unchanged(async () => { assert.deepEqual(await sweep(), { ran: false, why: 'off', forgotten: 0, signed: 0, checked: 0, found: 0, done: 0, failed: 0 }); });
    assert.deepEqual((await call('GET', '/admin/returning-accounts')).body, { enabled: false, ready: false, accounts: [], page: 1, more: false });
    assert.equal((await call('POST', `/admin/returning-accounts/${randomUUID()}/decide`, { decision: 'let_in', reason: 'Synthetic' })).status, 404);
    await switched(true);
    await unchanged(async () => { assert.equal((await sweep({ key: null })).why, 'no_key'); });
    assert.equal((await sweep()).found, 2, 'and then it finds both of them');
  });

  // ── What is kept ──────────────────────────────────────────────────────────
  it('keeps two codes and the offence of a banned person, and nobody of whom that can be read', async () => {
    const email = `${box()}@example.invalid`, phone = number(), id = await banned('scam', { email, phone }), other = await signUp();
    await sweep();
    const kept = await all('SELECT * FROM public.ban_return_signs WHERE user_id=$1 ORDER BY kind', [id]);
    assert.deepEqual(kept.map(row => [row.kind, row.offence, row.keep_until]), [['email', 'scam', null], ['phone', 'scam', null]]);
    assert.deepEqual(kept.map(row => row.code), [codesOf(KEY, { email }).email, codesOf(KEY, { phone }).phone]);
    for (const text of [email, email.split('@')[0]!, phone, phone.slice(1), KEY, 'Synthetic']) assert.ok(!JSON.stringify(kept).includes(text), text);
    assert.equal((await all('SELECT 1 FROM public.ban_return_signs WHERE user_id=$1', [other])).length, 0, 'nobody else has one');
    await gone(id);
    const left = await all('SELECT * FROM public.ban_return_signs WHERE id=ANY($1)', [kept.map(row => row.id)]); assert.equal(left.length, 2);
    for (const row of left) { assert.equal(row.user_id, null); assert.ok(!JSON.stringify(row).includes(id)); assert.ok(Math.abs(row.keep_until - Date.now() - YEARS_2) < 3 * 86_400_000, 'two years from now'); }
  });
  it('forgets them when the ban is lifted, and when the two years are over', async () => {
    const lifted = await banned('spam'), old = await banned('spam', { email: 'someone.very.old@example.invalid' }); await sweep();
    assert.equal((await call('POST', `/admin/users/${lifted}/restore`, {})).status, 200); await sweep();
    assert.equal((await all('SELECT 1 FROM public.ban_return_signs WHERE user_id=$1', [lifted])).length, 0);
    const [sign] = await all('SELECT id FROM public.ban_return_signs WHERE user_id=$1', [old]); await gone(old);
    await owner.query("UPDATE public.ban_return_signs SET keep_until=now()-interval '1 second' WHERE id=$1", [sign!.id]);
    const again = await signUp({ email: 'someone.very.old@example.invalid' }); await sweep();
    assert.equal((await rowsOf('ban_return_signs', [sign!.id])).length, 0); assert.equal(await matchOf(again), undefined, 'and nobody is recognised by it');
  });
  it('knows an offence that was named later, and calls a ban without one `other`', async () => {
    const id = await banned(null); await sweep(); assert.equal((await one('SELECT offence FROM public.ban_return_signs WHERE user_id=$1', [id]))!.offence, 'other');
    await call('POST', `/admin/users/${id}/ban`, { reason: 'Synthetic', offence: 'harassment' }); await sweep();
    assert.equal((await one('SELECT offence FROM public.ban_return_signs WHERE user_id=$1', [id]))!.offence, 'harassment');
  });

  // ── The start ─────────────────────────────────────────────────────────────
  for (const [offence, score] of [['spam', 40], ['fake_information', 40], ['harassment', 25], ['scam', 25]] as const) it(`begins with ${score} after ${offence}, is told, and can object`, async () => {
    const { id } = await back(offence); assert.equal(await scoreOf(id), null, 'a new account has no score');
    await sweep();
    assert.equal(await scoreOf(id), score); const [event] = await eventsOf(id), match = (await matchOf(id))!;
    assert.deepEqual([match.state, match.hold, match.matched_on, match.offence, match.start_score, match.trust_event_id], ['started', 'none', 'email', offence, score, event!.id]);
    assert.deepEqual([await heldOf(id), await limitsOf(id)], [[], []], 'everything can be used');
    const [notice, ...more] = await noticesOf(id); assert.equal(more.length, 0); assert.match(notice!.body, /begins with a lower trust score/); assert.equal(notice!.action_url, `/appeals?targetType=trust_score_event&targetId=${event!.id}`);
    // Again: nothing is done twice.
    assert.deepEqual((await changing(async () => { const again = await sweep(); assert.deepEqual([again.checked, again.found, again.done], [0, 0, 0]); })).changed, []);
    // An upheld objection takes back exactly this.
    const undone = await resolveAppeal(bridge.client, { id: randomUUID(), appellant_id: id, target_type: 'trust_score_event', target_id: event!.id, resolution_note: null, moderator_id: operator });
    assert.equal(undone.ok, true); assert.deepEqual([(await eventsOf(id))[0]!.status, (await capsOf(id)).length], ['dismissed', 0]);
    const left = (await scoreOf(id))!; assert.ok(left >= 50 && left < 60, `${left}: what is left is the small plus for the objection`);
  });
  it('rises again when things go well', async () => {
    const { id } = await back('harassment'); await sweep(); assert.equal(await scoreOf(id), 25);
    for (let at = 0; at < 6; at++) await recordTrustEvent(bridge.client, { userId: id, eventType: `synthetic_${at}`, category: 'plan_attendance', delta: 5, severity: 'minor', sourceId: String(at) });
    await recalculateTrustScore(bridge.client, id); const risen = (await scoreOf(id))!; assert.ok(risen > 30 && risen < 100, `${risen}`);
  });
  it('recognises the other ways to write an address, and nobody else', async () => {
    const name = randomBytes(6).toString('hex'), old = await banned('spam', { email: `ab.${name}@gmail.com` }); await sweep(); await gone(old);
    const same = await signUp({ email: `A.B${name}+two@googlemail.com`.toLowerCase() }), another = await signUp({ email: `ab.${name}@example.invalid` });
    await sweep(); assert.equal((await matchOf(same))?.state, 'started'); assert.equal(await matchOf(another), undefined); assert.equal(await scoreOf(another), null); assert.equal((await noticesOf(another)).length, 0);
    assert.equal(plainEmail(' A.b+c@GoogleMail.com '), 'ab@gmail.com'); assert.equal(plainEmail('A.b+c@example.invalid'), 'a.b@example.invalid'); assert.equal(plainEmail('+x@example.invalid'), null); assert.equal(plainEmail('none'), null);
  });
  it('signs somebody who asked for the deletion right after the ban, and looks at nobody who is leaving or has not confirmed the address', async () => {
    const email = `${box()}@example.invalid`, old = await banned('spam', { email }), status = (id: string, to: string) => owner.query('UPDATE public.profiles SET account_status=$2 WHERE id=$1', [id, to]);
    await status(old, 'pending_deletion'); await sweep(); assert.equal((await all('SELECT 1 FROM public.ban_return_signs WHERE user_id=$1', [old])).length, 1); await gone(old);
    const id = await signUp({ email }); await owner.query('UPDATE auth.users SET email_confirmed_at=NULL WHERE id=$1', [id]);
    assert.equal((await sweep()).checked, 0, 'anybody can type an address'); await owner.query('UPDATE auth.users SET email_confirmed_at=now() WHERE id=$1', [id]);
    await status(id, 'pending_deletion'); assert.equal((await sweep()).checked, 0); await status(id, 'active'); await sweep(); assert.equal((await matchOf(id))!.state, 'started');
  });
  it('looks at nobody before every ban has its sign, however many there are', async () => {
    const mark = randomBytes(4).toString('hex'), last = `many.${mark}.1100@example.invalid`;
    await owner.query(`INSERT INTO auth.users(id,email,email_confirmed_at,created_at) SELECT gen_random_uuid(),'many.${mark}.'||n||'@example.invalid',now()-interval '3 days',now()-interval '3 days' FROM generate_series(1,1100) n`);
    await owner.query(`INSERT INTO public.profiles(id,handle,name) SELECT id,'m_'||left(id::text,13),'Synthetic' FROM auth.users WHERE email LIKE 'many.${mark}.%' ON CONFLICT(id) DO NOTHING`);
    await owner.query(`INSERT INTO public.user_account_states(user_id,state,created_at) SELECT id,'banned',now()-interval '1 day'+split_part(split_part(email,'@',1),'.',3)::int*interval '1 second' FROM auth.users WHERE email LIKE 'many.${mark}.%'`);
    const id = await signUp({ email: last.replace('@', '+back@') }), first = await sweep(); assert.deepEqual([first.signed, first.checked], [1000, 0]);
    const second = await sweep(); assert.equal(second.signed, 100); assert.equal((await matchOf(id))?.state, 'open', 'it was a ban without an offence');
    await owner.query(`DELETE FROM public.ban_return_signs WHERE user_id IN (SELECT id FROM auth.users WHERE email LIKE 'many.${mark}.%')`); await owner.query(`DELETE FROM auth.users WHERE email LIKE 'many.${mark}.%'`);
  });
  it('is only for an account that was made after the ban', async () => {
    const phone = number(), before = await signUp({ at: new Date(Date.now() - 90_000_000) }); const old = await banned('scam', { phone }); await sweep(); await gone(old);
    await confirmPhone(before, phone); const { checked } = await sweep(); assert.equal(checked, 1, 'a number that is confirmed later is looked at'); assert.equal(await matchOf(before), undefined);
  });

  // ── The team first ────────────────────────────────────────────────────────
  for (const offence of ['violence', 'sexual', 'child_safety'] as const) it(`closes the account after ${offence}, and only the team lets it in, with 10`, async () => {
    const { id } = await back(offence); await sweep(); const match = (await matchOf(id))!;
    assert.deepEqual([match.state, match.hold, await heldOf(id), await scoreOf(id)], ['open', 'account', ['suspended'], null]); assert.notEqual(locks.get(id) ?? 'none', 'none', 'sign-in is locked');
    const listed = (await call('GET', '/admin/returning-accounts')).body; assert.deepEqual([listed.enabled, listed.ready], [true, true]);
    const row = listed.accounts.find((each: Json) => each.user_id === id); assert.deepEqual([row.offence, row.matched_on, row.hold], [offence, 'email', 'account']); assert.ok(!('trust_event_id' in row));
    for (let at = 0; at < 2; at++) await sweep(); assert.deepEqual(await heldOf(id), ['suspended'], 'time alone lets nobody in');
    assert.equal((await decide(id, 'let_in')).status, 200);
    assert.deepEqual([await scoreOf(id), await heldOf(id), locks.get(id), (await matchOf(id))!.state, (await matchOf(id))!.decided_by], [10, [], 'none', 'let_in', operator]);
    assert.equal((await decide(id, 'keep_out')).status, 409, 'it is decided'); assert.deepEqual(await heldOf(id), []);
    assert.equal((await one("SELECT count(*)::int AS n FROM public.moderation_actions WHERE target_user_id=$1 AND action_type='temporary_suspension'", [id]))!.n, 1);
  });
  it('is an ordinary new account when it was somebody else', async () => {
    const { id } = await back('violence'); await sweep(); assert.equal((await decide(id, 'not_them')).status, 200);
    assert.deepEqual([await scoreOf(id), await heldOf(id), (await eventsOf(id)).length, (await matchOf(id))!.state], [null, [], 0, 'not_them']); assert.match((await noticesOf(id))[0]!.body, /everything is fine/);
  });
  it('can be kept out, and is recognised the next time as well', async () => {
    const { id, email } = await back('sexual'); await sweep(); assert.equal((await decide(id, 'keep_out')).status, 200); assert.deepEqual(await heldOf(id), ['banned', 'suspended']);
    await sweep(); assert.equal((await one("SELECT offence FROM public.ban_return_signs WHERE user_id=$1 AND kind='email'", [id]))!.offence, 'sexual');
    await owner.query("UPDATE public.user_account_states SET created_at=now()-interval '1 minute' WHERE user_id=$1", [id]); await owner.query("UPDATE public.ban_return_signs SET banned_at=now()-interval '1 minute' WHERE user_id=$1", [id]); await gone(id);
    const third = await signUp({ email }); await sweep(); assert.equal((await matchOf(third))!.hold, 'account');
  });
  it('only limits an account that has the number, because numbers are passed on', async () => {
    const { id } = await back('violence', 'phone'); await sweep();
    assert.deepEqual([(await matchOf(id))!.matched_on, await heldOf(id), await limitsOf(id), await scoreOf(id)], ['phone', [], ['hosting', 'location_plan_join', 'messaging', 'private_plan_access'], null]);
    const [notice] = await noticesOf(id); assert.match(notice!.body, /checking your new account/); assert.doesNotMatch(notice!.body, /ban|number/i, 'the ban may be somebody else\'s business');
    assert.equal((await decide(id, 'not_them')).status, 200); assert.deepEqual([await limitsOf(id), await scoreOf(id)], [[], null]);
  });
  it('waits for the team without any limit, after a number and a smaller offence, or a ban without one', async () => {
    for (const [offence, by] of [['spam', 'phone'], ['scam', 'phone'], [null, 'email']] as const) {
      const { id } = await back(offence, by); await sweep();
      assert.deepEqual([(await matchOf(id))!.state, (await matchOf(id))!.hold, await heldOf(id), await limitsOf(id), await scoreOf(id), (await noticesOf(id)).length], ['open', 'none', [], [], null, 0], String(offence));
      assert.equal((await decide(id, 'let_in')).status, 200); assert.equal(await scoreOf(id), START_SCORE[offence ?? 'other']); assert.equal((await noticesOf(id)).length, 1);
    }
    const { id } = await back('spam', 'phone'); await sweep(); assert.equal((await decide(id, 'not_them')).status, 200); assert.equal((await noticesOf(id)).length, 0, 'they never noticed, and are not told');
  });
  it('is recognised by the address first, when both fit', async () => {
    const { id } = await back('scam', 'both'); await sweep(); assert.deepEqual([(await matchOf(id))!.matched_on, (await matchOf(id))!.state], ['email', 'started']);
    await sweep(); assert.equal((await sweep()).checked, 0, 'and is not looked at for ever');
  });

  // ── What goes wrong ───────────────────────────────────────────────────────
  it('finishes the next time what stopped halfway, and does nothing twice', async () => {
    for (const table of ['trust_events', 'trust_caps', 'ban_return_matches', 'feature_flags']) {
      const { id } = await back('spam');
      if (table === 'feature_flags') await owner.query("UPDATE public.feature_flags SET enabled=false WHERE flag='trust_engine_enabled'");
      else bridge.faults.push(({ method, target, body }) => (target === table && method === (table === 'ban_return_matches' ? 'PATCH' : 'POST') && JSON.stringify(body).includes(table === 'ban_return_matches' ? 'started' : id) ? { status: 503, body: { code: '57014', message: 'synthetic outage' } } : null));
      const { failed } = await sweep(); assert.equal(failed, 1, table); assert.equal((await matchOf(id))!.state, 'new'); assert.equal((await noticesOf(id)).length, 0, 'nobody is told what is not so');
      bridge.faults.length = 0; await owner.query("UPDATE public.feature_flags SET enabled=true WHERE flag='trust_engine_enabled'"); await sweep();
      assert.deepEqual([(await matchOf(id))!.state, await scoreOf(id), (await eventsOf(id)).length, (await capsOf(id)).length, (await noticesOf(id)).length], ['started', 40, 1, 1, 1], table);
    }
  });
  it('writes one line into the audit log, however often the account could not be closed', async () => {
    const { id } = await back('violence'); bridge.faults.push(({ method, target }) => (target === 'user_account_states' && method === 'POST' ? { status: 503, body: { code: '57014', message: 'synthetic outage' } } : null));
    for (let at = 0; at < 3; at++) assert.equal((await sweep()).failed, 1); bridge.faults.length = 0; await sweep();
    assert.deepEqual([await heldOf(id), (await all("SELECT 1 FROM public.moderation_actions WHERE target_user_id=$1", [id])).length], [['suspended'], 1]);
  });
  it('lets nobody in without the low score, and is open again when a decision fails', async () => {
    const { id } = await back('violence'); await sweep();
    bridge.faults.push(({ method, target }) => (target === 'trust_events' && method === 'POST' ? { status: 503, body: { code: '57014', message: 'synthetic outage' } } : null));
    assert.equal((await decide(id, 'let_in')).status, 500); assert.deepEqual([await heldOf(id), (await matchOf(id))!.state, (await matchOf(id))!.decided_by], [['suspended'], 'open', null]);
    bridge.faults.length = 0; assert.equal((await decide(id, 'let_in')).status, 200); assert.deepEqual([await heldOf(id), await scoreOf(id)], [[], 10]);
    assert.deepEqual(await saidOf(id), [['temporary_suspension', null], ['returning_let_in', null], ['returning_let_in_not_applied', 'returning_let_in'], ['returning_let_in', null]], 'the audit log says which one did not work');
  });
  it('says so in the audit log when a ban was not set, and not when only the end of a decision failed', async () => {
    const { id } = await back('violence', 'phone'); await sweep(); const outage = { status: 503, body: { code: '57014', message: 'synthetic outage' } };
    bridge.faults.push(({ method, target }) => (target === 'user_account_states' && method === 'POST' ? outage : null));
    assert.equal((await decide(id, 'keep_out')).status, 500); assert.deepEqual([await heldOf(id), (await limitsOf(id)).length, await saidOf(id)], [[], 4, [['permanent_ban', null], ['permanent_ban_not_applied', 'permanent_ban']]]);
    bridge.faults.length = 0; bridge.faults.push(({ method, target, body }) => (target === 'ban_return_matches' && method === 'PATCH' && JSON.stringify(body).includes('kept_out') ? outage : null));
    assert.equal((await decide(id, 'keep_out')).status, 500); assert.deepEqual([await heldOf(id), (await saidOf(id)).at(-1), (await matchOf(id))!.state], [['banned'], ['permanent_ban', null], 'open'], 'the ban is in force');
    bridge.faults.length = 0; assert.equal((await decide(id, 'keep_out')).status, 200); assert.equal((await matchOf(id))!.state, 'kept_out');
    const { id: other } = await back('violence'); await sweep(); bridge.faults.push(({ method, target, body }) => (target === 'ban_return_matches' && method === 'PATCH' && JSON.stringify(body).includes('not_them') ? outage : null));
    assert.equal((await decide(other, 'not_them')).status, 500); assert.deepEqual([await heldOf(other), (await saidOf(other)).at(-1), (await matchOf(other))!.state], [[], ['returning_not_them', null], 'open'], 'the account is open');
  });
  it('leaves no limit behind when the team bans them again', async () => {
    const { id } = await back('sexual', 'phone'); await sweep(); assert.equal((await limitsOf(id)).length, 4); assert.equal((await decide(id, 'keep_out')).status, 200);
    assert.deepEqual([await heldOf(id), await limitsOf(id)], [['banned'], []]); await call('POST', `/admin/users/${id}/restore`, {}); assert.deepEqual([await heldOf(id), await limitsOf(id)], [[], []]);
  });
  it('closes the account although its sign-in cannot be locked', async () => {
    noLock = true; const { id } = await back('violence'); await sweep(); assert.deepEqual([(await matchOf(id))!.state, await heldOf(id), locks.get(id)], ['open', ['suspended'], undefined]);
    assert.equal((await decide(id, 'keep_out')).status, 200); assert.deepEqual(await heldOf(id), ['banned', 'suspended']);
  });
  it('is one start when two servers look at the same moment', async () => {
    for (let at = 0; at < 5; at++) {
      const { id } = await back('spam'); await Promise.all([sweep(), sweep(), sweep()]); await sweep();
      assert.deepEqual([(await matchOf(id))!.state, await scoreOf(id), (await eventsOf(id)).length, (await noticesOf(id)).length], ['started', 40, 1, 1]);
    }
  });
  it('is decided by one person, and by another one when a server stopped halfway', async () => {
    const { id } = await back('violence'); await sweep(); const colleague = await signUp(), taken = (ago: string) => owner.query(`UPDATE public.ban_return_matches SET decided_by=$2, decided_at=now()-interval '${ago}' WHERE user_id=$1`, [id, colleague]);
    await taken('10 seconds'); assert.equal((await decide(id, 'keep_out')).status, 409); assert.deepEqual([await heldOf(id), (await matchOf(id))!.decided_by], [['suspended'], colleague]);
    await taken('3 minutes'); assert.ok((await call('GET', '/admin/returning-accounts')).body.accounts.some((row: Json) => row.user_id === id), 'it is still on the list');
    assert.equal((await decide(id, 'let_in')).status, 200); assert.deepEqual([await scoreOf(id), (await matchOf(id))!.state, (await matchOf(id))!.decided_by], [10, 'let_in', operator]);
    assert.equal((await decide(id, 'let_in')).status, 409, 'and not a second time');
  });
  it('does not lift what somebody else has decided', async () => {
    const { id } = await back('violence'); await sweep(); await call('POST', `/admin/users/${id}/suspend`, { reason: 'Another matter' });
    const answer = await decide(id, 'let_in'); assert.equal(answer.status, 409); assert.match(answer.body.message, /another reason/); assert.deepEqual([await heldOf(id), (await matchOf(id))!.state], [['suspended'], 'open']);
    // Then it was not them after all: a start that was already made is taken back.
    await call('POST', `/admin/users/${id}/restore`, {}); assert.equal((await decide(id, 'not_them')).status, 200); assert.deepEqual([(await eventsOf(id)).map(event => event.status), (await capsOf(id)).length, await scoreOf(id)], [['dismissed'], 0, null]);
  });

  // ── The team's side ───────────────────────────────────────────────────────
  it('takes the offence with a ban, on both routes, and no other word', async () => {
    const said = async (id: string) => (await one("SELECT metadata->>'offence' AS offence FROM public.moderation_actions WHERE target_user_id=$1 ORDER BY created_at DESC LIMIT 1", [id]))?.offence;
    const id = await signUp(), wrong = await call('POST', `/admin/users/${id}/ban`, { reason: 'Synthetic', offence: 'nonsense' });
    assert.equal(wrong.status, 400); assert.equal((await call('PATCH', `/admin/users/${id}/moderation-action`, { action_type: 'permanent_ban', offence: 'nonsense' })).status, 400); assert.deepEqual([await heldOf(id), await said(id)], [[], undefined]);
    assert.equal((await call('PATCH', `/admin/users/${id}/moderation-action`, { action_type: 'permanent_ban', reason: 'Synthetic', offence: 'scam' })).status, 200); assert.deepEqual([await heldOf(id), await said(id)], [['banned'], 'scam']);
    assert.equal(await said(await banned('sexual')), 'sexual'); assert.equal(await said(await banned(null)), null);
  });
  it('is for the team alone, and nobody decides about their own account', async () => {
    const stranger = await signUp(); tokens.stranger = stranger; const { id } = await back('violence'); await sweep(); const match = (await matchOf(id))!.id;
    for (const [method, path] of [['GET', '/admin/returning-accounts'], ['POST', `/admin/returning-accounts/${match}/decide`]] as const) assert.equal((await call(method, path, method === 'POST' ? { decision: 'let_in', reason: 'Synthetic' } : undefined, 'stranger')).status, 403);
    assert.equal((await call('POST', `/admin/returning-accounts/${match}/decide`, { decision: 'let_in' })).status, 400, 'a reason is needed');
    await owner.query('UPDATE public.ban_return_matches SET user_id=$2 WHERE id=$1', [match, operator]);
    assert.ok(!(await call('GET', '/admin/returning-accounts')).body.accounts.some((row: Json) => row.user_id === operator)); assert.equal((await call('POST', `/admin/returning-accounts/${match}/decide`, { decision: 'let_in', reason: 'Synthetic' })).status, 409);
    await owner.query('DELETE FROM public.ban_return_matches WHERE id=$1', [match]);
  });
  it('goes with the account, except for the signs', async () => {
    const { id } = await back('spam'); await sweep(); await owner.query('DELETE FROM public.trust_caps WHERE user_id=$1', [id]); await gone(id);
    assert.equal(await matchOf(id), undefined); assert.equal((await all('SELECT 1 FROM public.ban_return_checks WHERE user_id=$1', [id])).length, 0);
  });
});
