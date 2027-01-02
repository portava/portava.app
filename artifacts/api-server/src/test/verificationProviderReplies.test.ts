/** What counts as a provider's word that it erases a copy, and what happens to a
 * session that the provider made and no row names. Every provider here is a stand-in
 * for fetch. No request leaves the process.
 *
 * The replies follow each provider's documentation, read on 2026-12-19. None was
 * compared with a live provider. */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { _setTestClient } from '../lib/http.js';
import { _setTestServiceClient } from '../lib/supabase.js';
import { provesNotPerformed } from '../services/accountDeletion/identityRedactionJournal.js';
import { personaRequestDeletion } from '../services/identityVerification/persona.js';
import { stripeRequestDeletion } from '../services/identityVerification/stripeIdentity.js';
import { sumsubRequestDeletion } from '../services/identityVerification/sumsub.js';
import { _certifyIdentityProvidersForTest } from '../services/identityVerification/readiness.js';
import verificationRouter from '../routes/verification.js';
import { makeFailClosedClient, type FakeClientSpec } from './helpers/failClosedSupabase.js';

// Made of parts, so that no scanner takes a stand-in for a key.
const key = (...parts: string[]) => parts.join('_');
const ENV = { IDENTITY_PROVIDER: 'stripe', STRIPE_IDENTITY_SECRET_KEY: key('sk', 'test', 'synthetic'), STRIPE_IDENTITY_WEBHOOK_SECRET: key('whsec', 'synthetic'), PERSONA_API_KEY: key('persona', 'sandbox', 'synthetic'), PERSONA_TEMPLATE_ID: 'itmpl_synthetic',
  SUMSUB_APP_TOKEN: 'sbx:synthetic', SUMSUB_SECRET_KEY: 'synthetic', SUMSUB_LEVEL_NAME_ID: 'basic' };
const saved = Object.fromEntries([...Object.keys(ENV), 'PAYMENTS_ALLOW_LIVE'].map(name => [name, process.env[name]])), realFetch = globalThis.fetch;
let calls: Array<{ method: string; url: string }> = [], reply: (url: string, method: string) => Response = () => Response.json({});
before(() => {
  Object.assign(process.env, ENV); delete process.env['PAYMENTS_ALLOW_LIVE'];
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    if (String(input).startsWith('http://127.0.0.1')) return realFetch(input, init);
    const method = init?.method ?? 'GET'; calls.push({ method, url: String(input) }); return reply(String(input), method);
  }) as typeof fetch;
});
beforeEach(() => { calls = []; });
after(() => { globalThis.fetch = realFetch; for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; _setTestClient(null as never, false); _setTestServiceClient(null as never); });

describe('what counts as a provider erasing a copy', () => {
  const heard = async (ask: () => Promise<void>, body: unknown, status = 200) => {
    reply = () => typeof body === 'string' ? new Response(body, { status }) : Response.json(body, { status });
    return ask().then(() => 'accepted', error => (provesNotPerformed(error) ? 'refused' : 'silence'));
  };
  it('takes Stripe at its word only for this session, in a state it documents', async () => {
    const ask = () => stripeRequestDeletion('vs_1'), session = (redaction: unknown, id = 'vs_1') => ({ id, object: 'identity.verification_session', status: 'canceled', redaction });
    for (const status of ['processing', 'redacted']) assert.equal(await heard(ask, session({ status })), 'accepted', status);
    for (const body of [session(null), session({ status: 'failed' }), session({}), session({ status: 'redacted' }, 'vs_2'), {}, null, [], 'true', 'OK', '']) assert.equal(await heard(ask, body), 'silence', JSON.stringify(body));
    assert.deepEqual([await heard(ask, { error: {} }, 404), await heard(ask, { error: {} }, 500), await heard(ask, {}, 409)], ['refused', 'silence', 'silence']);
    assert.ok(calls.every(({ method, url }) => method === 'POST' && url === 'https://api.stripe.com/v1/identity/verification_sessions/vs_1/redact'));
  });
  it('asks Persona at the address it documents, and reads the time of the redaction', async () => {
    const ask = () => personaRequestDeletion('inq_1'), inquiry = (at: unknown, id = 'inq_1') => ({ data: { type: 'inquiry', id, attributes: { status: 'expired', 'redacted-at': at } } });
    assert.equal(await heard(ask, inquiry('2026-12-19T00:00:00.000Z')), 'accepted');
    for (const body of [inquiry(null), inquiry(''), inquiry('2026-12-19T00:00:00.000Z', 'inq_2'), { data: { id: 'inq_1' } }, {}, null, 'OK']) assert.equal(await heard(ask, body), 'silence', JSON.stringify(body));
    assert.equal(await heard(ask, { errors: [] }, 403), 'refused');
    assert.ok(calls.every(({ method, url }) => method === 'DELETE' && url === 'https://api.withpersona.com/api/v1/inquiries/inq_1'));
  });
  it('never takes Sumsub for confirmed, because no answer is documented', async () => {
    const ask = () => sumsubRequestDeletion('app_1');
    for (const body of [{ ok: 1 }, { id: 'app_1', deleted: true }, 'OK', '']) assert.equal(await heard(ask, body), 'silence', JSON.stringify(body));
    assert.equal(await heard(ask, { code: 404 }, 404), 'refused'); assert.ok(calls.length >= 5);
  });
});

describe('a session that the provider made and no row names', () => {
  let server: Server, base = '', seq = 0;
  const logged: string[] = [];
  before(async () => {
    _certifyIdentityProvidersForTest(['mock', 'stripe']);
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error: (_details: unknown, message: string) => { logged.push(message); } }; next(); });
    app.use('/api', verificationRouter);
    server = createServer(app); await new Promise<void>(done => { server.listen(0, '127.0.0.1', done); });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  });
  after(() => { server.close(); _certifyIdentityProvidersForTest(null); });

  /** `lands`: the rows that are there once the insert has failed with `code`. */
  async function start(code: string, lands: (userId: string) => Array<Record<string, unknown>>, redact: () => Response, failOn?: FakeClientSpec['failOn']) {
    const userId = `ee000000-0000-4000-a000-0000000001${String(++seq).padStart(2, '0')}`, rows: Record<string, Record<string, unknown>[]> = { profiles: [{ id: userId, account_status: 'active', verification_level: 'none' }], identity_verifications: [] };
    let failed = false;
    const spec: FakeClientSpec = { rows, users: { synthetic: userId }, failOn: context => (failed && failOn?.(context)) || null,
      failWritesOn: table => { if (table !== 'identity_verifications') return null; failed = true; rows.identity_verifications = lands(userId); return { code, message: 'synthetic' }; } };
    const client = makeFailClosedClient(spec); _setTestClient(client, true); _setTestServiceClient(client);
    reply = (_url, method) => method === 'POST' && !_url.endsWith('/redact') ? Response.json({ id: 'vs_new', url: 'https://verify.stripe.com/start/synthetic' }) : redact();
    calls = []; logged.length = 0;
    const response = await realFetch(`${base}/verification/session`, { method: 'POST', headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' }, body: JSON.stringify({ level: 'id_selfie' }) });
    return { status: response.status, body: await response.text(), redacted: calls.filter(({ url }) => url.endsWith('/redact')).map(({ url }) => url.split('/').at(-2)),
      record: (spec.inserted?.['identity_redaction_requests'] ?? []).map(({ phase, reference, user_id, provider_mode, reason }) => ({ phase, reference, mine: user_id === userId, provider_mode, reason })) };
  }
  const other = (userId: string) => [{ id: 'other', user_id: userId, provider: 'stripe', provider_session_id: 'vs_first', status: 'created', created_at: '2026-12-19' }];
  const own = (userId: string) => [{ id: 'own', user_id: userId, provider: 'stripe', provider_session_id: 'vs_new', status: 'created', created_at: '2026-12-19' }];
  const erased = () => Response.json({ id: 'vs_new', redaction: { status: 'processing' } });
  const entry = (phase: string, reason: string | null = null) => ({ phase, reference: 'vs_new', mine: true, provider_mode: 'test', reason });

  it('is taken back when another start was first, and the first one stays', async () => {
    const found = await start('23505', other, erased);
    assert.deepEqual([found.status, found.redacted, found.record], [409, ['vs_new'], [entry('dispatched'), entry('accepted')]]);
    assert.ok(!found.body.includes('vs_new') && !found.body.includes('vs_first'));
  });
  it('is taken back when its row could not be stored', async () => {
    for (const code of ['08006', '23505', '42501']) { const found = await start(code, () => [], erased); assert.deepEqual([found.status, found.redacted, found.record.length], [500, ['vs_new'], 2], code); }
  });
  it('is left alone when its row is there after all', async () => {
    const lost = await start('08006', own, erased); assert.deepEqual([lost.redacted, lost.record], [[], []], 'the write went through and lost its reply');
    const same = await start('23505', own, erased); assert.deepEqual([same.status, same.redacted, same.record], [200, [], []]);
  });
  it('stays on record for a later deletion when the provider refuses or says nothing', async () => {
    const refused = await start('23505', other, () => Response.json({ error: {} }, { status: 404 })); assert.deepEqual([refused.status, refused.record], [409, [entry('dispatched'), entry('not_performed', 'http_404')]]);
    const silent = await start('23505', other, () => Response.json({ id: 'vs_new' })); assert.deepEqual([silent.status, silent.record], [409, [entry('dispatched')]]);
    assert.ok(logged.some(text => /could not be taken back/.test(text)));
  });
  it('is not asked about while it cannot be read whether a row names it', async () => {
    const found = await start('08006', () => [], erased, ({ table }) => table === 'identity_verifications' ? { message: 'outage' } : null);
    assert.deepEqual([found.status, found.redacted, found.record], [500, [], []]); assert.ok(logged.some(text => /could not be taken back/.test(text)));
  });
});
