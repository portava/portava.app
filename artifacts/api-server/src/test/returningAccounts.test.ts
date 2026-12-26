/** Somebody who was banned signs up again (services/moderation/returningAccounts.ts): what needs no database. Everything
 * else is in db/safetyReview.db.test.ts. */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';
import express from 'express';

import { withBanOffence } from '../lib/banOffence.js';
import { _setTestClient } from '../lib/http.js';
import { getReturningAccountsSweepStatus, runReturningAccountsSweep } from '../lib/returningAccountsSweep.js';
import { _setTestServiceClient } from '../lib/supabase.js';
import returningRouter from '../routes/returningAccounts.js';
import { banReturnKey, codesOf, matchesOf, plainEmail, sweepReturningAccounts, type Sign } from '../services/moderation/returningAccounts.js';

const KEY = 'synthetic-key-for-this-test-only-000000', ADMIN = '11111111-1111-4111-8111-111111111111', MATCH = '22222222-2222-4222-8222-222222222222';
/** Remembers every table and function that was asked for. `flag`: the row of the switch, or the error of reading it. */
function database(flag: { data: unknown; error: unknown }, ready: unknown = true) {
  const asked: string[] = [];
  const answer = (name: string) => (name === 'feature_flags' ? flag : name === 'profiles' ? { data: { role: 'admin', account_status: 'active' }, error: null } : name === 'market_feature_ready' ? { data: ready, error: null } : { data: [], error: null });
  const query = (name: string): any => new Proxy({}, { get: (_, key) => (key === 'then' ? (done: (value: unknown) => void) => done(answer(name)) : () => query(name)) });
  return { asked, client: { from: (name: string) => { asked.push(name); return query(name); }, rpc: (name: string) => { asked.push(name); return query(name); }, auth: { getUser: async () => ({ data: { user: { id: ADMIN } }, error: null }) } } as any };
}
const ON = { data: { enabled: true }, error: null };
/** What there is before the migration, after it, and when the database does not answer. */
const NOT_ON: Array<[string, { data: unknown; error: unknown }]> = [['has no row', { data: null, error: null }], ['is off', { data: { enabled: false }, error: null }], ['cannot be read', { data: null, error: { code: '57014', message: 'synthetic' } }]];

describe('returning accounts, while the switch is not on', () => {
  let http: Server | undefined;
  afterEach(() => { http?.close(); http?.closeAllConnections(); http = undefined; _setTestClient(null, false); _setTestServiceClient(null); });
  for (const [name, flag] of NOT_ON) it(`asks for nothing but the switch when it ${name}`, async () => {
    const db = database(flag); assert.deepEqual(await sweepReturningAccounts(db.client, { key: KEY }), { ran: false, why: 'off', forgotten: 0, signed: 0, checked: 0, found: 0 });
    assert.deepEqual([...new Set(db.asked)], ['feature_flags']);
    _setTestClient(db.client, true); _setTestServiceClient(db.client);
    const app = express(); app.use(express.json()); app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {} }; next(); }); app.use(returningRouter);
    http = await new Promise<Server>(up => { const s = app.listen(0, '127.0.0.1', () => up(s)); }); const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/admin/returning-accounts`, headers = { authorization: 'Bearer synthetic', 'content-type': 'application/json' };
    const list = await fetch(url, { headers }), decide = await fetch(`${url}/${MATCH}/decide`, { method: 'POST', headers, body: JSON.stringify({ decision: 'not_them', reason: 'Synthetic reason that is long enough' }) });
    if (name === 'cannot be read') assert.equal(list.status, 500, 'an unread switch is not the same as an empty list'); else assert.equal((await list.json() as any).enabled, false);
    assert.equal(decide.status, 404); assert.ok(!db.asked.some(each => each.startsWith('ban_return') || each.startsWith('trust')), db.asked.join());
  });
  it('is a failure of the job when it is on and the key is missing', async () => {
    delete process.env.BAN_RETURN_KEY; const db = database(ON), before = getReturningAccountsSweepStatus().consecutiveFailures;
    await runReturningAccountsSweep(db.client); assert.equal(getReturningAccountsSweepStatus().consecutiveFailures, before + 1); assert.deepEqual([...new Set(db.asked)], ['feature_flags', 'market_feature_ready']);
    const open = database(ON, false); assert.equal((await sweepReturningAccounts(open.client, { key: KEY })).why, 'not_ready'); assert.deepEqual([...new Set(open.asked)], ['feature_flags', 'market_feature_ready'], 'on, and not confirmed');
    await runReturningAccountsSweep(database(NOT_ON[1]![1]).client); assert.equal(getReturningAccountsSweepStatus().consecutiveFailures, 0, 'switched off is no failure');
  });
});

describe('returning accounts, the rules', () => {
  it('gives nobody a score, a limit or a hold: the code of the matching names none of them', () => {
    const text = readFileSync(new URL('../services/moderation/returningAccounts.ts', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const word of ['trust_', 'START_SCORE', 'recordTrustEvent', 'createCap', 'applyRestriction', 'applyAccountRestriction', 'user_account_states', 'notifications', 'offence']) assert.ok(!text.includes(word), word);
  });
  it('takes no short key, and another key gives other codes', () => {
    assert.equal(banReturnKey({}), null); assert.equal(banReturnKey({ BAN_RETURN_KEY: 'x'.repeat(31) }), null); assert.equal(banReturnKey({ BAN_RETURN_KEY: KEY }), KEY);
    assert.equal(banReturnKey({ SESSION_SECRET: 'x'.repeat(64) }), null, 'nothing else is used instead: with another key nobody would be recognised');
    const who = { email: 'some.one@example.invalid', phone: '+447911123456' }, codes = codesOf(KEY, who);
    assert.match(codes.email!, /^[0-9a-f]{64}$/); assert.notEqual(codes.email, codesOf(`${KEY}1`, who).email); assert.notEqual(codes.phone, codesOf(`${KEY}1`, who).phone);
    assert.deepEqual(codesOf(KEY, { email: 'none', phone: '07911 123456' }), {}); assert.deepEqual(codesOf(KEY, { email: null, phone: null }), {});
  });
  it('reads the ways to write one address as one', () => {
    for (const [written, plain] of [[' Some.One+two@Example.invalid ', 'some.one@example.invalid'], ['s.o.m.e@gmail.com', 'some@gmail.com'], ['some@googlemail.com', 'some@gmail.com'], ['a@b@c', null], ['@example.invalid', null], ['', null]] as const) assert.equal(plainEmail(written), plain, written);
  });
  it('makes one match for each case, by the address when both fit, and none with a sign that has run out', () => {
    const now = new Date('2026-12-26T00:00:00Z'), codes = { email: 'e', phone: 'p' }, sign = (over: Partial<Sign> = {}): Sign => ({ case_ref: 'SC-1', kind: 'email', code: 'e', review_priority: 'standard', expires_at: '2027-01-01T00:00:00Z', ...over }), of = (signs: Sign[], who: Parameters<typeof matchesOf>[0] = codes) => matchesOf(who, signs, now).map(each => `${each.case_ref} ${each.kind}`);
    assert.deepEqual(of([]), []); assert.deepEqual(of([sign({ expires_at: now.toISOString() })]), []); assert.deepEqual(of([sign({ code: 'p' })]), [], 'the code of a number is no address'); assert.deepEqual(of([sign()], { phone: 'p' }), []);
    for (const signs of [[sign(), sign({ kind: 'phone', code: 'p' })], [sign({ kind: 'phone', code: 'p' }), sign()]]) assert.deepEqual(of(signs), ['SC-1 email']); assert.deepEqual(of([sign(), sign({ case_ref: 'SC-2', kind: 'phone', code: 'p' })]), ['SC-1 email', 'SC-2 phone']);
  });
  it('takes an offence with a ban, or none, and no other word', () => {
    assert.deepEqual(withBanOffence({ offence: 'scam' }, { report_id: 'r' }), { ok: true, metadata: { report_id: 'r', offence: 'scam' } }); assert.deepEqual(withBanOffence({ offence: 'scam' }, undefined), { ok: true, metadata: { offence: 'scam' } });
    for (const body of [undefined, null, {}, { offence: null }]) assert.deepEqual(withBanOffence(body, undefined), { ok: true, metadata: undefined });
    for (const offence of ['', 'nonsense', 7, ['scam']]) assert.equal(withBanOffence({ offence }, undefined).ok, false, String(offence));
  });
});
