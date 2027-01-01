/** An administrator releases a deletion that never reported back (4455): the route, the
 * queue and the report, over plain rows. What the database decides and erases, or does not,
 * is in db/accountDeletionRelease.db.test.ts. Permanent deletion is switched off in here. */
import { after, before, beforeEach, describe, it } from 'node:test'; import './helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { _setTestClient } from '../lib/http.js';
import { _setTestServiceClient } from '../lib/supabase.js';
import adminRouter from '../routes/admin.js';
import { readDeletionReconciliation, type DeletionReconciliation } from '../services/accountDeletion/DeletionReconciliation.js';
import { RELEASE_MIGRATION } from '../services/accountDeletion/interruptedRelease.js';

type Row = Record<string, any>;
const USER = 'aaaaaaaa-0000-4000-8000-000000000001', ADMIN = 'aaaaaaaa-0000-4000-8000-000000000002';
const REQUEST = 'cccccccc-0000-4000-8000-000000000001', GENERATION = 'bbbbbbbb-0000-4000-8000-000000000001', TOKEN = 'dddddddd-0000-4000-8000-000000000001';
const SETTLE = 'settle_account_auth_deletion', RELEASE = 'release_interrupted_account_deletion';
const LEDGER = [{ ...RELEASE_MIGRATION }];
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const claimed = (values: Row = {}): Row => ({ deletion_request_id: REQUEST, user_id: USER, status: 'executing', requested_at: '2026-12-01T00:00:00Z', scheduled_at: null, completed_at: null, failure_code: null,
  retry_count: 0, execution_token: TOKEN, execution_started_at: ago(600), execution_subject_id: null, recovery_generation: GENERATION, recovery_verified: true, deleted_counts: {}, tombstoned_counts: {}, policy_version: null, worker_version: null, ...values });

/** Reads over `rows`; every rpc and every write is kept. Anything a deletion would do has no answer here. */
function store(rows: Record<string, Row[]>, answers: Record<string, unknown> = {}) {
  const rpcs: Array<[string, Row]> = [], writes: string[] = [], failed = { code: '08006', message: 'synthetic outage' };
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = []; let single = false;
    const query: any = {
      select: () => query, order: () => query, limit: () => query, range: () => query, or: () => query,
      eq: (column: string, value: unknown) => { tests.push(row => row[column] === value); return query; },
      neq: (column: string, value: unknown) => { tests.push(row => row[column] !== value); return query; },
      in: (column: string, values: unknown[]) => { tests.push(row => values.includes(row[column])); return query; },
      is: () => query, not: () => query, gt: () => { tests.push(() => false); return query; },
      insert: () => { writes.push(table); return query; }, update: () => { writes.push(table); return query; }, delete: () => { writes.push(table); return query; }, upsert: () => { writes.push(table); return query; },
      maybeSingle: () => { single = true; return query; }, single: () => { single = true; return query; },
      then: (done: any, broken: any) => Promise.resolve().then(() => {
        const found = (rows[table] ?? []).filter(row => tests.every(test => test(row))).map(row => structuredClone(row));
        return { data: single ? found[0] ?? null : found, count: found.length, error: null };
      }).then(done, broken),
    };
    return query;
  };
  const client: any = { from, auth: { getUser: async () => ({ data: { user: { id: ADMIN } }, error: null }) },
    rpc: async (name: string, args: Row) => { rpcs.push([name, args]); const answer = answers[name]; return answer === undefined ? { data: null, error: failed } : { data: answer, error: null }; } };
  return { client, rpcs, writes };
}
const people = (role = 'admin') => ({ profiles: [{ id: USER, role: 'user' }, { id: ADMIN, role, account_status: 'active' }] });

let server: http.Server, base: string; const previous = process.env.ACCOUNT_DELETION_ENABLED;
before(async () => {
  const app = express(); app.use(express.json()); app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); }); app.use(adminRouter);
  server = http.createServer(app); await new Promise<void>((done, failed) => { server.once('error', failed); server.listen(0, '127.0.0.1', done); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
beforeEach(() => { delete process.env.ACCOUNT_DELETION_ENABLED; });
after(() => { server.close(); _setTestClient(null as any, true); _setTestServiceClient(null); if (previous === undefined) delete process.env.ACCOUNT_DELETION_ENABLED; else process.env.ACCOUNT_DELETION_ENABLED = previous; });

async function ask(db: ReturnType<typeof store>, method: 'GET' | 'POST', path: string, body?: Row) {
  _setTestClient(db.client, true); _setTestServiceClient(db.client);
  const response = await fetch(`${base}/admin/deletion-requests${path}`, { method, headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() as any };
}
const command = { generation: GENERATION, reason: '  The worker was stopped with its server  ' };
const reconcile = (db: ReturnType<typeof store>, body: Row = command) => ask(db, 'POST', `/${REQUEST}/reconcile`, body);
const interrupted = { ok: false, error: 'terminal_dispatch_unverified' };

describe('POST /admin/deletion-requests/:id/reconcile on an attempt that never reported back', () => {
  it('releases it with who, which one and why, and says that nothing was completed', async () => {
    for (const alreadyReleased of [false, true]) {
      const db = store({ ...people(), user_deletion_requests: [claimed()] }, { [SETTLE]: interrupted, [RELEASE]: { ok: true, alreadyReleased } });
      const { status, body } = await reconcile(db);
      assert.deepEqual([status, body], [200, { ok: true, completed: false, released: true, alreadyReleased, deletionRequestId: REQUEST, generation: GENERATION }]);
      assert.deepEqual(db.rpcs, [SETTLE, RELEASE].map(name => [name, { p_actor: ADMIN, p_request: REQUEST, p_generation: GENERATION, p_reason: command.reason.trim() }]));
      assert.deepEqual(db.writes, [], 'the release and its record are one transaction of the database');
    }
  });
  it('gives the reason of a refusal, and holds the request whenever the answer is not plain', async () => {
    for (const [answer, words] of [[{ ok: false, error: 'deletion_still_running' }, /less than 15 minutes ago.*Nothing was changed/], [{ ok: false, error: 'deletion_changed' }, /Refresh the list/],
      [{ ok: false, error: 'admin_reconciliation_required' }, /Only an active administrator/], [{ ok: false, error: 'deletion_not_releasable' }, /remains on hold/]] as const) {
      const { status, body } = await reconcile(store({ ...people(), user_deletion_requests: [claimed()] }, { [SETTLE]: interrupted, [RELEASE]: answer }));
      assert.deepEqual([status, body.error, body.released], [409, 'conflict', undefined], JSON.stringify(answer)); assert.match(body.message, words);
    }
  });
  it('does not say that it is on hold when the answer was lost, because it may have been released', async () => {
    for (const answer of [undefined, null, { ok: true }, { ok: 'yes', alreadyReleased: false }]) {
      const { status, body } = await reconcile(store({ ...people(), user_deletion_requests: [claimed()] }, { [SETTLE]: interrupted, [RELEASE]: answer }));
      assert.deepEqual([status, body.released], [502, undefined], JSON.stringify(answer)); assert.match(body.message, /could not be confirmed. Refresh/); assert.doesNotMatch(body.message, /hold/);
    }
    // A database without 4455 is not asked at all: the service client refuses the call before it is sent.
    const db = store({ ...people(), user_deletion_requests: [claimed()] }, { [SETTLE]: interrupted }), rpc = db.client.rpc;
    for (const code of ['SCHEMA_MISSING', 'SCHEMA_UNKNOWN', 'PGRST202']) {
      db.client.rpc = async (name: string, args: Row) => name === RELEASE ? { data: null, error: { code } } : rpc(name, args);
      const { status, body } = await reconcile(db); assert.equal(status, 409, code); assert.match(body.message, /remains on hold/);
    }
  });
  it('never asks for a release of anything else, or for anybody else', async () => {
    for (const answer of [{ ok: false, error: 'auth_deletion_unsettled' }, { ok: false, error: 'deletion_changed' }, undefined]) {
      const db = store({ ...people(), user_deletion_requests: [claimed()] }, { [SETTLE]: answer, [RELEASE]: { ok: true, alreadyReleased: false } });
      assert.equal((await reconcile(db)).status, 409); assert.deepEqual(db.rpcs.map(([name]) => name), [SETTLE], JSON.stringify(answer));
    }
    const settled = store({ ...people(), user_deletion_requests: [claimed({ status: 'completed' })] }, { [SETTLE]: { ok: true, completed: true, alreadyCompleted: true } });
    assert.deepEqual([(await reconcile(settled)).body.completed, settled.rpcs.length], [true, 1], 'a result that is there is confirmed as before');
    for (const [db, body, status] of [[store(people('user')), command, 403], [store(people()), { ...command, reason: ' x ' }, 400], [store(people()), { ...command, generation: 'latest' }, 400]] as const) {
      assert.equal((await reconcile(db, body)).status, status); assert.deepEqual([db.rpcs, db.writes], [[], []]);
    }
  });
});

describe('the queue of deletions', () => {
  it('offers a release only for an attempt that was never dispatched, and only where the database can', async () => {
    const dispatched = claimed({ deletion_request_id: TOKEN, recovery_generation: TOKEN, execution_subject_id: USER }), failed = claimed({ deletion_request_id: ADMIN, recovery_generation: ADMIN, user_id: ADMIN, status: 'failed' });
    const flags = async (ledger: Row[]) => (await ask(store({ ...people(), user_deletion_requests: [claimed(), dispatched, failed], schema_migration_ledger: ledger }), 'GET', '')).body.requests.map((row: Row) => [row.can_release, row.can_reconcile]);
    assert.deepEqual(await flags(LEDGER), [[true, false], [false, true], [false, false]]);
    for (const ledger of [[], [{ ...RELEASE_MIGRATION, checksum: 'another file' }]]) assert.deepEqual(await flags(ledger), [[false, false], [false, true], [false, false]]);
  });
});

describe('the report on an attempt that never reported back', () => {
  async function read(rows: Record<string, Row[]>): Promise<DeletionReconciliation> {
    const db = store({ ...people(), schema_migration_ledger: LEDGER, ...rows }, { lock_recoverable_account_identity: true }), result = await readDeletionReconciliation(db.client, REQUEST);
    assert.equal(result.kind, 'ok', JSON.stringify(result)); assert.deepEqual(db.writes, []); assert.ok(!db.rpcs.some(([name]) => name === RELEASE), 'a report releases nothing');
    return (result as { report: DeletionReconciliation }).report;
  }
  const started = (minutes: number) => ({ user_deletion_requests: [claimed()], moderation_actions: [{ target_user_id: USER, action_type: 'account_permanent_deletion_authorized', created_at: ago(minutes), metadata: { deletion_request_id: REQUEST, execution_token: TOKEN } }] });
  it('waits for 15 minutes, then names the release and that nothing goes on by itself', async () => {
    const early = await read(started(5)), late = await read(started(16)), unknown = await read({ user_deletion_requests: [claimed()] });
    assert.deepEqual([early.phase, early.nextAction], ['claimed_nothing_erased', 'wait_then_refresh']); assert.match(early.decisionNeeded!, /less than 15 minutes ago/);
    for (const found of [late, unknown]) {
      assert.deepEqual([found.phase, found.nextAction], ['claimed_nothing_erased', 'resolve_hold_then_review']);
      assert.match(found.decisionNeeded!, /One administrator may release.*erases nothing.*new reviewed attempt.*switched off on this server/);
    }
  });
  it('goes on holding where the database cannot release', async () => {
    const found = await read({ ...started(16), schema_migration_ledger: [] });
    assert.equal(found.nextAction, 'hold_for_decision'); assert.match(found.decisionNeeded!, /4455 is not installed/);
  });
});
