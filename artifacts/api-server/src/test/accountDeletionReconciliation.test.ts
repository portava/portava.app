/** Units behind interrupted-deletion recovery: the receipt stamp, the identity
 * vendor journal, the schema holds, the read-only report and its admin route.
 * The same behaviour over real PostgreSQL and killed processes is in
 * db/accountDeletionInterruption.db.test.ts. Nothing here reaches a provider. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { _setTestClient } from '../lib/http.js';
import { _setTestServiceClient } from '../lib/supabase.js';
import router from '../routes/adminDeletionReconciliation.js';
import { caveatWarnings, earlierCounts, inheritedCaveats, outcomesNotRecorded, readReceiptStamp, receiptStamp, RECEIPT_CAVEATS } from '../services/accountDeletion/receiptEvidence.js';
import { IDENTITY_REDACTION_ACTION, identityRedactionJournal, provesNotPerformed, redactionStates } from '../services/accountDeletion/identityRedactionJournal.js';
import { accountErasureHold, erasureHoldRefusal, REFUSING_REFERENCES, UNCHECKED_RECORDS } from '../services/accountDeletion/erasureHolds.js';
import { LEDGER_READS, OWNED_READS, PRESENCE_READS, REFERENCE_READS } from '../services/accountDeletion/erasureHoldReads.js';
import { readDeletionReconciliation, type DeletionReconciliation } from '../services/accountDeletion/DeletionReconciliation.js';
import { mustKeepReferences, requestProviderDeletionForUser, unresolvedReferences } from '../services/identityVerification/providerErasure.js';
import { PaymentsLiveModeRefusedError } from '../lib/paymentsMode.js';

type Row = Record<string, any>;
const USER = 'aaaaaaaa-0000-4000-8000-000000000001', ADMIN = 'aaaaaaaa-0000-4000-8000-000000000002';
const REQUEST = 'cccccccc-0000-4000-8000-000000000001', GENERATION = 'bbbbbbbb-0000-4000-8000-000000000001', TOKEN = 'dddddddd-0000-4000-8000-000000000001';
const VERSION = '2026-12-18.3';

/** The PostgREST calls these modules make, over plain rows. A table in `fail`
 * answers an error; one named in `lose` commits the write and loses the reply.
 * One in `deny` is private, and one in `absent` does not exist. */
function store(rows: Record<string, Row[]>, options: { fail?: string[]; deny?: string[]; absent?: string[]; refuseWrites?: boolean; lose?: string[]; identity?: unknown; onRead?: (table: string) => void } = {}) {
  const writes: Array<[string, Row]> = [];
  const broken = { message: 'synthetic outage', code: '08006' };
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = []; let inserted: Row | undefined, order = '', descending = false, limit = Infinity, single = false;
    const run = () => {
      options.onRead?.(table);
      if (options.fail?.includes(table)) return { data: null, error: broken };
      if (options.deny?.includes(table)) return { data: null, error: { code: '42501', message: 'permission denied' } };
      if (options.absent?.includes(table)) return { data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } };
      if (inserted && options.refuseWrites) return { data: null, error: broken };
      const held = rows[table] ??= [];
      if (inserted) {
        if (held.some(row => row.id === inserted!.id)) return { data: null, error: { code: '23505', message: 'duplicate key' } };
        held.push(inserted); writes.push([table, inserted]);
        return { data: null, error: options.lose?.includes(table) ? broken : null };
      }
      let found = held.filter(row => tests.every(test => test(row)));
      if (order) found = [...found].sort((a, b) => (a[order] < b[order] ? -1 : 1) * (descending ? -1 : 1));
      found = found.slice(0, limit).map(row => structuredClone(row));
      return { data: single ? found[0] ?? null : found, error: null };
    };
    const query: any = {
      select: () => query, insert: (row: Row) => { inserted = structuredClone(row); return query; },
      eq: (column: string, value: unknown) => { tests.push(row => row[column] === value); return query; },
      neq: (column: string, value: unknown) => { tests.push(row => row[column] !== value); return query; },
      not: (column: string, _is: 'is', value: unknown) => { tests.push(row => (row[column] ?? null) !== value); return query; },
      is: (column: string, value: unknown) => { tests.push(row => (row[column] ?? null) === value); return query; },
      gt: (column: string, value: any) => { tests.push(row => row[column] > value); return query; },
      in: (column: string, values: unknown[]) => { tests.push(row => values.includes(row[column])); return query; },
      order: (column: string, { ascending }: { ascending: boolean }) => { order = column; descending = !ascending; return query; },
      limit: (count: number) => { limit = count; return query; },
      maybeSingle: () => { single = true; return query; },
      then: (done: any, failed: any) => Promise.resolve().then(run).then(done, failed),
    };
    return query;
  };
  const rpc = async (name: string) => name === 'lock_recoverable_account_identity' && options.identity !== undefined
    ? { data: options.identity, error: null } : { data: null, error: { message: `unexpected ${name}` } };
  return { client: { from, rpc, auth: { getUser: async () => ({ data: { user: { id: ADMIN } }, error: null }) } } as any, rows, writes };
}

describe('receipt stamp', () => {
  it('reads back every caveat it writes, in one order', () => {
    const none = { steps: [], warnings: [] };
    assert.equal(receiptStamp(VERSION, [], none), VERSION);
    const all = receiptStamp(VERSION, ['storage-unconfirmed', 'identity-requests-unrecorded', 'earlier-counts-unknown'], { steps: [{ step: 'request_provider_verification_deletion', ok: false }], warnings: [] });
    assert.deepEqual(readReceiptStamp(all), { version: VERSION, caveats: [...RECEIPT_CAVEATS], recordsCaveats: true });
    assert.equal(receiptStamp(VERSION, [...RECEIPT_CAVEATS], none), all, 'a later clean attempt drops nothing');
    const refused = [{ step: 'delete_storage:post-media', ok: false }], unrecorded = [...refused, { step: 'record_storage_outcome', ok: false }];
    assert.equal(receiptStamp(VERSION, [], { steps: refused, warnings: [] }), `${VERSION}+storage-unconfirmed`);
    assert.equal(receiptStamp(VERSION, [], { steps: unrecorded, warnings: ['post media objects may remain in storage'] }), VERSION, 'its rows were kept, so the retry finds every object');
    assert.equal(receiptStamp(VERSION, ['storage-unconfirmed'], { steps: unrecorded, warnings: [] }), `${VERSION}+storage-unconfirmed`, 'what an earlier attempt lost stays lost');
    assert.equal(new Set(caveatWarnings(RECEIPT_CAVEATS)).size, RECEIPT_CAVEATS.length);
  });
  it('marks storage unconfirmed for a failed removal, a failed path read and a short one', () => {
    for (const outcome of [
      { steps: [{ step: 'delete_storage:post-media', ok: false }], warnings: [] },
      { steps: [{ step: 'collect_post_media_paths', ok: false }], warnings: [] },
      { steps: [], warnings: ['Some objects may remain in storage'] },
    ]) assert.equal(receiptStamp(VERSION, [], outcome), `${VERSION}+storage-unconfirmed`);
    assert.equal(receiptStamp(VERSION, [], { steps: [{ step: 'delete_storage:post-media', ok: true }, { step: 'delete_posts', ok: false }], warnings: ['other'] }), VERSION);
  });
  it('vouches for nothing it does not recognise', () => {
    for (const stamp of [null, undefined, 7, '', 'worker', '2026-12-18', `${VERSION}+`, `${VERSION}+made-up`]) {
      assert.deepEqual([readReceiptStamp(stamp).recordsCaveats, readReceiptStamp(stamp).caveats], [false, []], String(stamp));
    }
    for (const stamp of [`${VERSION}+storage-unconfirmed+x`, '2027-01-01.1+new-unknown.storage-unconfirmed', 'worker+storage-unconfirmed']) {
      assert.deepEqual([readReceiptStamp(stamp).recordsCaveats, readReceiptStamp(stamp).caveats], [false, ['storage-unconfirmed']], `${stamp} keeps what it does name`);
      assert.deepEqual(inheritedCaveats({ worker_version: stamp, retry_count: 1 }), ['earlier-counts-unknown', 'identity-requests-unrecorded', 'storage-unconfirmed']);
    }
    assert.equal(earlierCounts({ worker_version: '2026-12-18.2+made-up', retry_count: 1 }), 'unknown');
    for (const [stamp, records] of [['2026-12-18.2', false], ['2026-12-18.10', true], ['2027-01-01.1', true], ['2026-11-30.9', false]] as const) assert.equal(readReceiptStamp(stamp).recordsCaveats, records, stamp);
  });
  it('calls earlier counts recorded only where that is proved', () => {
    const counts = (worker_version: unknown, retry_count: unknown, recovery_verified = true) => earlierCounts({ worker_version, retry_count, recovery_verified });
    assert.deepEqual([counts(null, 0), counts('2026-12-18.2', 1), counts(VERSION, 9)], ['recorded', 'recorded', 'recorded']);
    for (const row of [counts(null, 1), counts('2026-12-18.2', 2), counts('2026-12-01.1', 1), counts(null, 0, false), counts('2026-12-18.2', 'x'), counts(`${VERSION}+earlier-counts-unknown`, 1)]) assert.equal(row, 'unknown');
    for (const older of ['2026-12-17.1', '2026-12-17.2', '2026-12-18.1']) assert.equal(counts(older, 1), 'unknown', `${older} lost its counts when it failed`);
    assert.equal(earlierCounts(null), 'unknown');
    // A running or finished attempt writes over the stamp of the one that failed.
    assert.deepEqual([earlierCounts({ worker_version: '2026-12-18.2', retry_count: 1 }, false), earlierCounts({ worker_version: '2026-12-18.2', retry_count: 0 }, false)], ['unknown', 'recorded']);
  });
  it('starts an attempt with what the last one could not vouch for', () => {
    assert.deepEqual(inheritedCaveats(null), [...RECEIPT_CAVEATS], 'an unreadable receipt is assumed to have carried every caveat');
    const unrecorded = ['identity-requests-unrecorded', 'storage-unconfirmed'], from = (worker_version: string | null, retry_count: number, deleted_counts: unknown = null) => inheritedCaveats({ worker_version, retry_count, deleted_counts });
    assert.deepEqual(from(null, 0), [], 'a first attempt');
    assert.deepEqual(from(null, 2), ['earlier-counts-unknown', ...unrecorded]);
    assert.deepEqual(from('2026-12-18.2', 1, { posts: 0 }), unrecorded, 'it passed the posts step, and could not say what went wrong there');
    assert.deepEqual(from('2026-12-18.2', 1, { media_events: 3 }), [], 'it stopped while every object and reference still had its row');
    assert.deepEqual(from('2026-12-17.2', 1, { media_events: 3 }), ['earlier-counts-unknown', ...unrecorded], 'a version that lost counts proves nothing');
    assert.deepEqual(from(VERSION, 3, { posts: 1 }), []);
    assert.deepEqual(from(`${VERSION}+identity-copy-unconfirmed.storage-unconfirmed`, 1), ['storage-unconfirmed'], 'the journal carries the vendor outcome, and stamps it again if it is still open');
    assert.deepEqual(from(`${VERSION}+identity-requests-unrecorded`, 1), ['identity-requests-unrecorded'], 'nothing can ever settle this one');
    assert.deepEqual([outcomesNotRecorded({ worker_version: '2026-12-18.2', deleted_counts: { posts: 4 } }), outcomesNotRecorded({ worker_version: VERSION, deleted_counts: { posts: 4 } })], [true, false]);
  });
});

describe('identity vendor journal', () => {
  const claim = { p_admin: ADMIN, p_request: REQUEST, p_generation: GENERATION }, target = { provider: 'stripe', reference: 'vs_synthetic' };
  const phases = (rows: Row[]) => rows.map(({ metadata }) => `${metadata.sequence}:${metadata.phase}`);
  const status = (httpStatus: number) => Object.assign(new Error('synthetic'), { httpStatus });

  it('records the intent before it sends and the answer after', async () => {
    const db = store({}), seen: string[][] = [];
    await identityRedactionJournal(db.client, USER, claim).once(target, async () => { seen.push(phases(db.rows.moderation_actions!)); });
    assert.deepEqual([seen, phases(db.rows.moderation_actions!)], [[['1:dispatched']], ['1:dispatched', '1:accepted']]);
    assert.ok(db.writes.every(([, row]) => row.action_type === IDENTITY_REDACTION_ACTION && row.target_user_id === USER && row.performed_by === ADMIN));
    let again = 0;
    await identityRedactionJournal(db.client, USER, claim).once(target, async () => { again++; });
    assert.equal(again, 0, 'accepted is final');
  });
  it('never sends again after silence, and may after proof of refusal', async () => {
    for (const [error, sends, left] of [[new Error('socket hang up'), 1, ['1:dispatched']], [status(503), 1, ['1:dispatched']], [status(409), 1, ['1:dispatched']],
      [status(400), 2, ['1:dispatched', '1:not_performed', '2:dispatched', '2:accepted']], [Object.assign(new Error('x'), { notSent: true }), 2, ['1:dispatched', '1:not_performed', '2:dispatched', '2:accepted']]] as const) {
      const db = store({}); let sent = 0;
      const attempt = () => identityRedactionJournal(db.client, USER, claim).once(target, async () => { if (++sent === 1) throw error; });
      await assert.rejects(attempt());
      const outstanding = await identityRedactionJournal(db.client, USER, claim).outstanding();
      assert.deepEqual(outstanding, [target]);
      await attempt().catch(() => {});
      assert.deepEqual([sent, phases(db.rows.moderation_actions!)], [sends, left]);
    }
    assert.deepEqual([408, 409, 429, 404, 500].map(code => provesNotPerformed(status(code))), [false, false, true, true, false]);
  });
  it('sends nothing unless its own intent is stored', async () => {
    let sent = 0; const send = async () => { sent++; };
    await assert.rejects(identityRedactionJournal(store({}, { fail: ['moderation_actions'] }).client, USER, claim).once(target, send));
    assert.equal(sent, 0, 'no readable history, no send');
    // Both workers read an empty history; only one owns the row.
    const db = store({}), workers = [0, 1].map(() => identityRedactionJournal(db.client, USER, claim));
    await Promise.all(workers.map(worker => worker.outstanding()));
    const outcomes = await Promise.allSettled(workers.map(worker => worker.once(target, send)));
    assert.deepEqual([sent, outcomes.filter(({ status }) => status === 'rejected').length], [1, 1]);
  });
  it('proves a write whose reply was lost, and reads no guess from a damaged record', async () => {
    const db = store({}, { lose: ['moderation_actions'] }); let sent = 0;
    await identityRedactionJournal(db.client, USER, claim).once(target, async () => { sent++; });
    assert.deepEqual([sent, phases(db.rows.moderation_actions!)], [1, ['1:dispatched', '1:accepted']]);
    assert.throws(() => redactionStates([{ metadata: { ...target, sequence: 1, phase: 'maybe' } }]));
    assert.throws(() => redactionStates([{ metadata: null }]));
  });
  it('refuses contradictory, incomplete or out-of-order vendor attempts before any repeat send', async () => {
    const row = (sequence: number, phase: string) => ({
      id: sequence + phase, target_user_id: USER, action_type: IDENTITY_REDACTION_ACTION,
      metadata: { ...target, sequence, phase },
    });
    const sent = row(1, 'dispatched'), no = row(1, 'not_performed'), yes = row(1, 'accepted');
    const next = row(2, 'dispatched');
    for (const rows of [[sent, no, yes], [yes, sent, no], [no], [sent, next], [yes, sent, next],
      [sent, no, row(3, 'dispatched')], [row(Number.MAX_SAFE_INTEGER + 1, 'dispatched')]]) {
      let calls = 0;
      const journal = identityRedactionJournal(store({ moderation_actions: rows }).client, USER, claim);
      await assert.rejects(journal.once(target, async () => { calls++; }), /unreadable/);
      assert.equal(calls, 0);
    }
    assert.deepEqual(redactionStates([next, no, sent]), [{ ...target, sequence: 2, state: 'dispatched' }]);
  });
  it('covers a reference whose verification row is already gone, and names only what is unresolved', async () => {
    const db = store({ identity_verifications: [{ id: '1', user_id: USER, provider: 'stripe', provider_verification_ref: 'vs_kept' }],
      moderation_actions: [{ id: '0', target_user_id: USER, action_type: IDENTITY_REDACTION_ACTION, metadata: { provider: 'stripe', reference: 'vs_gone', sequence: 1, phase: 'dispatched' } }] });
    const asked: string[] = [];
    const provider = { name: 'stripe', requestProviderDeletion: async (reference: string) => { asked.push(reference); } } as any;
    const error = await requestProviderDeletionForUser(db.client, USER, () => provider, identityRedactionJournal(db.client, USER, claim)).then(() => null, (reason: unknown) => reason);
    assert.deepEqual([asked, unresolvedReferences(error), mustKeepReferences(error)], [['vs_kept'], ['vs_gone'], false]);
  });
  it('says when a row is the only thing that still names a reference', async () => {
    const rows = () => ({ identity_verifications: [{ id: '1', user_id: USER, provider: 'stripe', provider_verification_ref: 'vs_kept' }, { id: '2', user_id: USER, provider: 'stripe', provider_verification_ref: 'vs_kept' }] });
    const ask = async (options: Parameters<typeof store>[1], unrecorded = false) => {
      const db = store(rows(), options), asked: string[] = [], provider = { name: 'stripe', requestProviderDeletion: async (reference: string) => { asked.push(reference); } } as any;
      const error = await requestProviderDeletionForUser(db.client, USER, () => provider, identityRedactionJournal(db.client, USER, claim, unrecorded)).then(() => null, (reason: unknown) => reason);
      return { asked, keep: mustKeepReferences(error), refs: unresolvedReferences(error), recorded: phases(db.rows.moderation_actions ?? []) };
    };
    const askTwo = async () => {
      const options: Parameters<typeof store>[1] = {}, db = store({ identity_verifications: ['vs_a', 'vs_b'].map(reference => ({ id: reference, user_id: USER, provider: 'stripe', provider_verification_ref: reference })) }, options), asked: string[] = [];
      const journal = identityRedactionJournal(db.client, USER, claim);
      const once: typeof journal.once = (target, send) => { options.refuseWrites = target.reference === 'vs_a'; return journal.once(target, send); };
      const provider = { name: 'stripe', requestProviderDeletion: async (reference: string) => { asked.push(reference); throw new Error('synthetic 503'); } } as any;
      const error = await requestProviderDeletionForUser(db.client, USER, () => provider, { ...journal, once }).then(() => null, (reason: unknown) => reason);
      return { asked, keep: mustKeepReferences(error), refs: unresolvedReferences(error) };
    };
    assert.deepEqual(await ask({}), { asked: ['vs_kept'], keep: false, refs: [], recorded: ['1:dispatched', '1:accepted'] }, 'two rows with one reference ask once');
    assert.deepEqual(await ask({ fail: ['identity_verifications'] }), { asked: [], keep: true, refs: [], recorded: [] });
    assert.deepEqual(await ask({ fail: ['moderation_actions'] }), { asked: [], keep: true, refs: [], recorded: [] });
    assert.deepEqual(await ask({ refuseWrites: true }), { asked: [], keep: true, refs: ['vs_kept'], recorded: [] });
    assert.deepEqual(await askTwo(), { asked: ['vs_b'], keep: true, refs: ['vs_a', 'vs_b'] }, 'a later failure does not release the row that only names the first');
    assert.deepEqual(await ask({}, true), { asked: [], keep: false, refs: ['vs_kept'], recorded: ['1:dispatched'] }, 'an earlier attempt may have asked: recorded as possibly sent, and left for a person');
  });
  it('asks only the vendor that issued a reference, and may ask later whatever was never sent', async () => {
    const asked: string[] = [], vendor = (name: string) => () => ({ name, requestProviderDeletion: async (reference: string) => { asked.push(`${name} ${reference}`); } }) as any;
    const refusedKey = () => ({ name: 'persona', requestProviderDeletion: async () => { throw new PaymentsLiveModeRefusedError({ provider: 'stripe', refusal: 'live_event_not_allowed', liveAllowed: false }); } }) as any;
    for (const unusable of [vendor('stripe'), refusedKey, () => { throw new Error('IDENTITY_PROVIDER is not set'); }]) {
      asked.length = 0;
      const db = store({ identity_verifications: [{ id: '1', user_id: USER, provider: 'persona', provider_verification_ref: 'inq_1' }] });
      const attempt = (factory: () => any, journaled = true) => requestProviderDeletionForUser(db.client, USER, factory, journaled ? identityRedactionJournal(db.client, USER, claim) : undefined).then(() => null, (reason: unknown) => reason);
      const failed = await attempt(unusable);
      assert.deepEqual([asked, unresolvedReferences(failed), phases(db.rows.moderation_actions!)], [[], ['inq_1'], ['1:dispatched', '1:not_performed']]);
      assert.deepEqual(unresolvedReferences(await attempt(unusable, false)), ['inq_1'], 'named without a journal too');
      assert.equal(await attempt(vendor('persona')), null);
      assert.deepEqual([asked, phases(db.rows.moderation_actions!)], [['persona inq_1'], ['1:dispatched', '1:not_performed', '2:dispatched', '2:accepted']]);
    }
  });
});

describe('schema holds', () => {
  const entry = (owned: string, by?: string) => REFUSING_REFERENCES.find(item => item.owned === owned && (!by || item.by === by))!;
  it('finds nothing for an account with nothing that refuses', async () => {
    assert.equal(await accountErasureHold(store({}).client, USER), null);
    assert.equal(await accountErasureHold(store({ rent_buddy_bookings: [{ id: 'b', traveler_id: USER, buddy_id: 'p' }], rent_buddy_profiles: [{ id: 'p', user_id: USER }] }).client, USER), null, 'a booking with oneself goes with the account');
  });
  it('finds every listed reference on its own', async () => {
    for (const { hold, owned, by, references } of REFUSING_REFERENCES) for (const [table, column] of references) {
      const mine = by === 'id' ? USER : 'mine', theirs = by === 'id' ? ADMIN : 'theirs', extra = table === 'trip_plan_items' ? { plan_scope: 'subgroup' } : {};
      const rows: Record<string, Row[]> = { [owned]: [{ id: mine, [by]: USER }, { id: theirs, [by]: ADMIN }] };
      (rows[table] ??= []).push({ id: 'child', ...extra, [column]: theirs });
      assert.equal(await accountErasureHold(store(structuredClone(rows)).client, USER), null, `${table}.${column} of another account`);
      rows[table]!.push({ id: 'child-2', ...extra, [column]: mine });
      assert.equal(await accountErasureHold(store(rows).client, USER), `erasure_held:${hold}`, `${table}.${column}`);
    }
    for (const table of ['creator_attributions', 'creator_earning_entries', 'rent_buddy_earnings_entries']) {
      assert.equal(await accountErasureHold(store({ [table]: [{ id: '1', beneficiary_user_id: USER }] }).client, USER), 'erasure_held:ledger_records', table);
    }
  });
  it('reads each table and column under its own name', () => {
    const asked = (read: (sc: any) => any) => { const seen: string[] = [], query: any = { select: (list: string) => { seen.push(list); return query; }, limit: () => query }; read({ from: (table: string) => { seen.push(table); return query; } }); return seen; };
    for (const reads of [OWNED_READS, LEDGER_READS]) for (const [table, read] of Object.entries(reads)) assert.deepEqual(asked(read), [table, 'id']);
    for (const [table, read] of Object.entries(PRESENCE_READS)) assert.deepEqual(asked(read), [table, '*']);
    for (const [table, columns] of Object.entries(REFERENCE_READS)) for (const [column, read] of Object.entries(columns)) assert.deepEqual(asked(read), [table, column]);
    const listed = new Set(REFUSING_REFERENCES.flatMap(({ references }) => references.map(([table, column]) => `${table}.${column}`)));
    assert.deepEqual(new Set(Object.entries(REFERENCE_READS).flatMap(([table, columns]) => Object.keys(columns).map(column => `${table}.${column}`))), listed);
  });
  it('reads past the first page of owned rows', async () => {
    const reports = Array.from({ length: 450 }, (_, index) => ({ id: `r${String(index).padStart(4, '0')}`, reporter_id: USER }));
    assert.equal(await accountErasureHold(store({ reports, report_evidence: [{ id: 'e', report_id: 'r0449' }] }).client, USER), 'erasure_held:report_evidence');
  });
  it('reads every row however many there are, and refuses a page that does not move on', async () => {
    const reports = Array.from({ length: 10_401 }, (_, index) => ({ id: `r${String(index).padStart(5, '0')}`, reporter_id: USER }));
    assert.equal(await accountErasureHold(store({ reports }).client, USER), null);
    assert.equal(await accountErasureHold(store({ reports, report_evidence: [{ id: 'e', report_id: 'r10400' }] }).client, USER), 'erasure_held:report_evidence');
    const { client } = store({ reports }), stuck = { ...client, from: (table: string) => { const query = client.from(table); query.gt = () => query; return query; } };
    assert.equal(await accountErasureHold(stuck, USER), 'erasure_hold_unreadable');
  });
  it('lets a plan for the whole crew lose its subgroup', async () => {
    const rows = { trip_subgroups: [{ id: 'g', created_by: USER }], trip_plan_items: [{ id: 'i', subgroup_id: 'g', plan_scope: 'all_crew' }] };
    assert.equal(await accountErasureHold(store(rows).client, USER), null);
  });
  it('holds a captioned contribution only where two would become the same row', async () => {
    const own = (id: string, moment_id: string, caption: string | null = 'SYNTHETIC') => ({ id, moment_id, caption, contributor_id: USER, post_id: null, media_asset_id: null });
    const held = (...rows: Row[]) => accountErasureHold(store({ shared_moments: [{ id: 'mine', owner_id: USER }, { id: 'm1', owner_id: ADMIN }], shared_moment_contributions: rows }).client, USER);
    assert.equal(await held(own('1', 'mine'), own('2', 'mine'), { ...own('3', 'mine'), contributor_id: null }, own('4', 'm1')), null, 'their own moment goes with the account');
    assert.equal(await held(own('1', 'm1'), own('2', 'm2'), own('3', 'm1', null)), null);
    assert.equal(await held(own('1', 'm1'), own('2', 'm1')), 'erasure_held:moment_contributions');
    assert.equal(await held(own('1', 'm1'), { ...own('2', 'm1'), contributor_id: null }), 'erasure_held:moment_contributions');
    assert.equal(await held(own('1', 'm1'), { ...own('2', 'm1'), contributor_id: null, post_id: 'kept' }, { ...own('3', 'm2'), contributor_id: null }), null);
  });
  it('stops when a hold cannot be read, and says so plainly', async () => {
    for (const table of ['creator_attributions', 'reports', 'shared_moment_contributions', entry('rent_buddy_reviews', 'reviewee_id').owned]) assert.equal(await accountErasureHold(store({}, { fail: [table] }).client, USER), 'erasure_hold_unreadable', table);
    const buddy = { rent_buddy_profiles: [{ id: 'p', user_id: USER }] };
    assert.equal(await accountErasureHold(store(buddy, { deny: ['rab_rescue_responses'] }).client, USER), 'erasure_hold_not_permitted');
    assert.equal(await accountErasureHold(store(buddy, { deny: ['rab_rescue_responses'], fail: ['reports'] }).client, USER), 'erasure_hold_unreadable', 'an outage may still clear');
    assert.equal(await accountErasureHold(store({ ...buddy, creator_attributions: [{ id: '1', beneficiary_user_id: USER }] }, { deny: ['rab_rescue_responses'] }).client, USER), 'erasure_held:ledger_records', 'a hold that was found is still named');
    const refused = (error: string, before: Row[] = []) => erasureHoldRefusal({ ok: false, steps: [...before, { error }] });
    assert.match(refused('erasure_held:ledger_records,report_evidence')!, /: ledger records, report evidence\. This attempt erased nothing\. An earlier attempt may/);
    assert.match(refused('erasure_hold_unreadable')!, /could not be read\. This attempt erased nothing\./);
    assert.match(refused('earlier_evidence_unreadable')!, /earlier attempt could not confirm could not be read\. This attempt erased nothing\./);
    assert.match(refused('erasure_hold_not_permitted')!, /Trying again will not help/);
    assert.equal(refused('terminal_dispatch_unverified'), null);
    assert.equal(refused('erasure_held:ledger_records', [{}]), null, 'a later check, after content may be gone');
    assert.match(erasureHoldRefusal({ ok: false, steps: [{ step: 'check_erasure_holds', error: 'erasure_held:ledger_records' }, { step: 'finalize_execution_claim', error: 'x' }] })!, /ledger records\..*may still be held\. Read the reconciliation report before another attempt\.$/);
    assert.equal(erasureHoldRefusal({ ok: false, steps: [{ step: 'authorize_permanent_deletion', error: 'x' }, { step: 'finalize_execution_claim', error: 'x' }] }), null);
  });
});

const receipt = (values: Row = {}): Row => ({ deletion_request_id: REQUEST, user_id: USER, status: 'pending', requested_at: '2026-12-01T00:00:00Z', completed_at: null, failure_code: null,
  retry_count: 0, execution_token: null, execution_subject_id: null, recovery_generation: GENERATION, recovery_verified: true, deleted_counts: null, tombstoned_counts: null, policy_version: null, worker_version: null, ...values });
const claimed = { status: 'executing', execution_token: TOKEN };
const dispatched = { ...claimed, execution_subject_id: USER, failure_code: 'auth_delete_dispatched', worker_version: VERSION, deleted_counts: { posts: 2, media_assets: 0, media_events: 1 } };
const world = (values: Row = {}, rows: Record<string, Row[]> = {}) => ({ user_deletion_requests: [receipt(values)], profiles: [{ id: USER, role: 'user' }, { id: ADMIN, role: 'admin' }], ...rows });

describe('deletion report', () => {
  async function read(rows: Record<string, Row[]>, options: Parameters<typeof store>[1] = {}): Promise<DeletionReconciliation> {
    const db = store(rows, { absent: Object.values(UNCHECKED_RECORDS), ...options }), result = await readDeletionReconciliation(db.client, REQUEST);
    assert.equal(result.kind, 'ok'); assert.deepEqual(db.writes, [], 'a report writes nothing');
    return (result as { report: DeletionReconciliation }).report;
  }
  const fence = { media_event_erasure_fences: [{ user_id: USER }] };
  const noProfile = { profiles: [{ id: ADMIN, role: 'admin' }] };

  it('names each phase, the next safe action and whether a decision is owed', async () => {
    const cases: Array<[string, Record<string, Row[]>, Parameters<typeof store>[1], string, boolean]> = [
      ['pending', world(), {}, 'review_and_execute', false],
      ['pending', world(), { absent: [] }, 'review_and_execute', true],
      ['pending', world({}, { creator_attributions: [{ id: '1', beneficiary_user_id: USER }] }), {}, 'resolve_hold_then_review', true],
      ['pending', world(), { fail: ['reports'] }, 'wait_then_refresh', true],
      ['pending', world({}, { rent_buddy_profiles: [{ id: 'p', user_id: USER }] }), { deny: ['rab_rescue_responses'] }, 'resolve_hold_then_review', true],
      ['pending', world({}, noProfile), {}, 'wait_then_refresh', false],
      ['pending', world({}, noProfile), { identity: false }, 'hold_for_decision', true],
      ['failed', world({ status: 'failed', retry_count: 1, worker_version: VERSION }), {}, 'review_and_execute', false],
      ['cancelled', world({ status: 'cancelled' }), {}, 'none', false],
      ['claimed_nothing_erased', world(claimed), {}, 'hold_for_decision', true],
      ['claimed_partly_erased', world(claimed, fence), {}, 'hold_for_decision', true],
      ['claimed_unknown', world(claimed), { fail: ['media_event_erasure_fences'] }, 'hold_for_decision', true],
      ['claimed_unknown', world({ ...claimed, recovery_verified: false }), {}, 'hold_for_decision', true],
      ['dispatched_identity_present', world(dispatched), {}, 'hold_for_decision', true],
      ['dispatched_identity_absent', world(dispatched, noProfile), { identity: false }, 'confirm_result', false],
      ['dispatched_identity_unknown', world(dispatched, noProfile), {}, 'wait_then_refresh', false],
      ['completed_confirmed', world({ status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', worker_version: VERSION }), {}, 'none', false],
      ['completed_confirmed', world({ status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', worker_version: `${VERSION}+earlier-counts-unknown` }), {}, 'none', false],
      ...['storage-unconfirmed', 'identity-copy-unconfirmed', 'identity-requests-unrecorded'].map((caveat): [string, Record<string, Row[]>, Parameters<typeof store>[1], string, boolean] =>
        ['completed_confirmed', world({ status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', worker_version: `${VERSION}+${caveat}` }), {}, 'hold_for_decision', true]),
      ['completed_unverified', world({ status: 'completed', user_id: null, worker_version: VERSION }), {}, 'hold_for_decision', true],
      ['completed_unverified', world({ status: 'executed' }), {}, 'hold_for_decision', true],
      ['subject_missing', world({ user_id: null }), {}, 'hold_for_decision', true],
      ['unrecognised', world({ status: 'paused' }), {}, 'hold_for_decision', true],
    ];
    for (const [phase, rows, options, nextAction, decision] of cases) {
      const found = await read(rows, options);
      assert.deepEqual([found.phase, found.nextAction, found.decisionNeeded !== null], [phase, nextAction, decision], phase);
    }
  });
  it('gives a count its meaning and never turns unknown into zero', async () => {
    const deleted = async (values: Row) => (await read(world(values))).receipt.deleted.posts;
    assert.deepEqual(await deleted({}), { value: 0, meaning: 'total' });
    assert.deepEqual(await deleted({ status: 'failed', retry_count: 1, worker_version: VERSION, deleted_counts: { posts: 3 } }), { value: 3, meaning: 'total' });
    assert.deepEqual(await deleted({ status: 'failed', retry_count: 2, worker_version: `${VERSION}+earlier-counts-unknown`, deleted_counts: { posts: 3 } }), { value: 3, meaning: 'at_least' });
    for (const posts of [undefined, null, -1, 1.5, '3']) assert.deepEqual(await deleted({ status: 'failed', retry_count: 1, worker_version: VERSION, deleted_counts: { posts } }), { value: null, meaning: 'unknown' });
    assert.deepEqual(await deleted({ ...claimed, worker_version: VERSION, deleted_counts: { posts: 3 } }), { value: 3, meaning: 'at_least' }, 'an attempt is still running');
    for (const status of ['failed', 'executing']) assert.deepEqual(await deleted({ status, retry_count: 1, deleted_counts: { posts: 3 } }), { value: null, meaning: 'unknown' }, 'no worker vouches for it');
  });
  it('gives every reason it has, and no other', async () => {
    const reasons = async (values: Row, rows: Record<string, Row[]> = {}) => [...(await read(world(values, rows))).reasons].sort();
    const authorized = { moderation_actions: [{ id: 'a', target_user_id: USER, action_type: 'account_permanent_deletion_authorized', created_at: '2026-12-02', metadata: { deletion_request_id: REQUEST, execution_token: TOKEN } }] };
    assert.deepEqual(await reasons({}), []);
    assert.deepEqual(await reasons(claimed, authorized), ['counts_not_recorded_yet']);
    assert.deepEqual(await reasons(claimed), ['attempt_start_unknown', 'counts_not_recorded_yet']);
    assert.deepEqual(await reasons({ status: 'failed', retry_count: 1, worker_version: VERSION }), []);
    assert.deepEqual(await reasons({ status: 'failed', retry_count: 1 }), ['earlier-counts-unknown', 'outcomes_not_recorded']);
  });
  it('counts unanswered storage and vendor requests, and gives up rather than guess', async () => {
    const event = (id: string, event_type: string, path: string, media_asset_id = 'm') => ({ id, media_asset_id, event_type, details: { path } });
    const redaction = (reference: string, phase: string) => ({ id: reference + phase, target_user_id: USER, action_type: IDENTITY_REDACTION_ACTION, created_at: '2026-12-02', metadata: { provider: 'stripe', reference, sequence: 1, phase } });
    const rows = { ...fence, media_assets: [{ id: 'm', owner_user_id: USER, uploader_user_id: USER }, { id: 'u', owner_user_id: ADMIN, uploader_user_id: USER }, { id: 'x', owner_user_id: ADMIN, uploader_user_id: ADMIN }],
      media_asset_lifecycle_events: [event('1', 'purge_object_started', 'a'), event('2', 'purge_object_absent', 'a'), event('3', 'purge_object_started', 'b'), event('4', 'purge_object_started', 'a', 'u'), event('5', 'purge_object_started', 'a', 'x')],
      moderation_actions: [redaction('vs_1', 'dispatched'), redaction('vs_1', 'accepted'), redaction('vs_2', 'dispatched'),
        redaction('vs_3', 'dispatched'), redaction('vs_3', 'not_performed')] };
    const found = await read(world(claimed, rows));
    assert.deepEqual([found.evidence.mediaObjectsUnknown, found.evidence.identityVendor], [2, { accepted: 1, unknown: 1, notPerformed: 1 }], 'an asset they only uploaded counts, another person\'s does not');
    assert.ok(['media_outcome_unknown', 'identity_vendor_outcome_unknown'].every(reason => found.reasons.includes(reason as never)));
    const blind = await read(world(claimed, rows), { fail: ['media_asset_lifecycle_events', 'moderation_actions'] });
    assert.deepEqual([blind.evidence.mediaObjectsUnknown, blind.evidence.identityVendor, blind.reasons.includes('evidence_unreadable')], [null, null, true]);
    const waiting = await read(world({ status: 'failed', retry_count: 1, worker_version: VERSION }, rows));
    assert.equal(waiting.nextAction, 'review_and_execute'); assert.match(waiting.decisionNeeded!, /Whether it was sent, refused or lost is unknown.*who checks with the provider/);
  });
  it('asks for a decision on each unknown while it can still be looked up', async () => {
    const failed = { status: 'failed', retry_count: 1, worker_version: VERSION };
    const asked = (reference: string, phase: string) => ({ id: reference + phase, target_user_id: USER, action_type: IDENTITY_REDACTION_ACTION, created_at: '2026-12-02', metadata: { provider: 'stripe', reference, sequence: 1, phase } });
    const told = async (values: Row, rows: Record<string, Row[]> = {}, options: Parameters<typeof store>[1] = {}) => { const { nextAction, decisionNeeded } = await read(world(values, rows), options); return [nextAction, decisionNeeded ?? '']; };
    const vendor = /who checks with the provider before/, leftover = /who looks first/;
    const [next, unanswered] = await told({ ...failed, worker_version: `${VERSION}+identity-copy-unconfirmed` }, { moderation_actions: [asked('vs_1', 'dispatched')] });
    assert.equal(next, 'review_and_execute'); assert.match(unanswered!, vendor); assert.doesNotMatch(unanswered!, leftover);
    assert.deepEqual(await told({ ...failed, worker_version: `${VERSION}+identity-copy-unconfirmed` }, { moderation_actions: [asked('vs_1', 'dispatched'), asked('vs_1', 'not_performed')] }), ['review_and_execute', ''], 'the next attempt asks again');
    const [, objects] = await told({ ...failed, worker_version: `${VERSION}+storage-unconfirmed` });
    assert.match(objects!, leftover); assert.doesNotMatch(objects!, vendor);
    for (const version of ['2026-12-18.2', `${VERSION}+identity-requests-unrecorded.storage-unconfirmed`]) {
      const [, both] = await told({ ...failed, worker_version: version, deleted_counts: { posts: 1 } });
      assert.match(both!, vendor); assert.match(both!, leftover);
    }
    for (const table of ['media_asset_lifecycle_events', 'moderation_actions']) {
      const [wait, why] = await told(failed, { media_assets: [{ id: 'm', owner_user_id: USER, uploader_user_id: USER }] }, { fail: [table] });
      assert.equal(wait, 'wait_then_refresh', `${table} unreadable is not zero`); assert.match(why!, /nothing is known either way/);
    }
    const finished = { status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', deleted_counts: { posts: 1 } };
    for (const version of ['2026-12-18.2', null]) { const [hold, why] = await told({ ...finished, worker_version: version }); assert.equal(hold, 'hold_for_decision'); assert.match(why!, /kept no record/); }
    assert.match((await told({ ...finished, worker_version: '2027-01-01.1+new-unknown.storage-unconfirmed' }))[1]!, /never confirmed removed/);
  });
  it('reads no meaning into evidence that went with the identity or was never kept', async () => {
    const gone = (await read(world(dispatched, noProfile), { identity: false })).evidence;
    assert.deepEqual([gone.erasureBegan, gone.identityVendor], [true, null], 'the cascade took the fence and the journal');
    for (const values of [{ status: 'failed', retry_count: 1, worker_version: '2026-12-18.2', deleted_counts: { posts: 2 } }, { status: 'failed', retry_count: 1 }, { status: 'failed', retry_count: 1, worker_version: `${VERSION}+identity-requests-unrecorded` }]) {
      assert.equal((await read(world(values))).evidence.identityVendor, null, 'no journal is not a journal of nothing');
    }
    const old = await read(world({ status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', worker_version: '2026-12-18.2', retry_count: 1, deleted_counts: { posts: 0 } }));
    assert.deepEqual([old.reasons, old.receipt.deleted.posts, old.nextAction], [['earlier-counts-unknown', 'outcomes_not_recorded'], { value: 0, meaning: 'at_least' }, 'hold_for_decision']);
  });
  it('separates what refuses, what could not be read and what nobody can read', async () => {
    const buddy = { rent_buddy_profiles: [{ id: 'p', user_id: USER }] }, deny = ['rab_rescue_responses'];
    const unread = await read(world(dispatched, buddy), { deny });
    assert.deepEqual(unread.reasons, ['attempt_start_unknown', 'erasure_hold_not_permitted']);
    assert.doesNotMatch(unread.decisionNeeded!, /refuses/, 'no refusal was seen'); assert.match(unread.decisionNeeded!, /Whether it was sent is unknown.*read grant/);
    const both = await read(world(dispatched, { ...buddy, creator_attributions: [{ id: '1', beneficiary_user_id: USER }] }), { deny });
    assert.deepEqual(both.reasons, ['attempt_start_unknown', 'erasure_hold_not_permitted', 'held_ledger_records']); assert.match(both.decisionNeeded!, /refuses/);
    const { notChecked, reasons, decisionNeeded } = await read(world(), { absent: [], deny: Object.values(UNCHECKED_RECORDS) });
    assert.deepEqual([notChecked, reasons], [Object.keys(UNCHECKED_RECORDS), ['records_not_checked']]); assert.match(decisionNeeded!, /open fares/);
  });
  it('carries no token, person, path or vendor reference', async () => {
    const report = await read(world(claimed, { ...fence, media_assets: [{ id: 'm', owner_user_id: USER, uploader_user_id: USER }], moderation_actions: [
      { id: '1', target_user_id: USER, action_type: 'account_permanent_deletion_authorized', created_at: '2026-12-02T00:00:00Z', metadata: { deletion_request_id: REQUEST, execution_token: TOKEN } },
      { id: '2', target_user_id: USER, action_type: IDENTITY_REDACTION_ACTION, created_at: '2026-12-02', metadata: { provider: 'stripe', reference: 'vs_private', sequence: 1, phase: 'dispatched' } }],
      media_asset_lifecycle_events: [{ id: '1', media_asset_id: 'm', actor_user_id: USER, event_type: 'purge_object_started', details: { path: 'private/path' } }] }));
    const found = JSON.stringify(report);
    assert.deepEqual([report.evidence.mediaObjectsUnknown, report.evidence.identityVendor?.unknown, report.attempts.currentStartedAt], [1, 1, '2026-12-02T00:00:00Z'], 'every private value was read');
    for (const secret of [TOKEN, USER, ADMIN, 'vs_private', 'private/path']) assert.ok(!found.includes(secret), secret);
  });
  it('never mixes two states, and tells a newer cycle apart from a missing one', async () => {
    // The second change keeps the status: the identity deletion is dispatched mid-read.
    for (const change of [{ status: 'failed' }, { execution_subject_id: USER }]) {
      const rows = world(claimed);
      const moving = store(rows, { onRead: table => { if (table === 'media_event_erasure_fences') Object.assign(rows.user_deletion_requests[0]!, change); } });
      assert.equal((await readDeletionReconciliation(moving.client, REQUEST)).kind, 'changing', Object.keys(change)[0]);
    }
    assert.equal((await readDeletionReconciliation(store(world()).client, REQUEST, TOKEN)).kind, 'moved_on');
    assert.equal((await readDeletionReconciliation(store({}).client, REQUEST)).kind, 'not_found');
    assert.equal((await readDeletionReconciliation(store(world(), { fail: ['user_deletion_requests'] }).client, REQUEST)).kind, 'unavailable');
  });
});

describe('GET /admin/deletion-requests/:id/reconciliation', () => {
  let server: http.Server, base: string;
  before(async () => {
    const app = express(); app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); }); app.use(router);
    server = http.createServer(app); await new Promise<void>((done, failed) => { server.once('error', failed); server.listen(0, '127.0.0.1', done); });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => server.close());
  async function get(rows: Record<string, Row[]>, path = REQUEST, options: Parameters<typeof store>[1] = {}) {
    const db = store(rows, options); _setTestClient(db.client, true); _setTestServiceClient(db.client);
    const response = await fetch(`${base}/admin/deletion-requests/${path}/reconciliation`.replace(/(\?.*)\/reconciliation$/, '/reconciliation$1'), { headers: { authorization: 'Bearer synthetic' } });
    return { status: response.status, body: await response.json() as any, cache: response.headers.get('cache-control'), db };
  }
  it('answers an admin, uncached, and changes nothing but the access log', async () => {
    const { status, body, cache, db } = await get(world(claimed));
    assert.deepEqual([status, body.phase, body.nextAction, cache], [200, 'claimed_nothing_erased', 'hold_for_decision', 'private, no-store']);
    assert.ok(db.writes.every(([table]) => table === 'admin_access_log'), JSON.stringify(db.writes.map(([table]) => table)));
  });
  it('refuses everyone else before reading the request', async () => {
    const seen: string[] = [], rows = world(claimed); rows.profiles[1]!.role = 'user';
    const { status } = await get(rows, REQUEST, { onRead: table => seen.push(table) });
    assert.equal(status, 403); assert.deepEqual([...new Set(seen)], ['profiles']);
  });
  it('separates a bad id, a missing request, a newer cycle and an outage', async () => {
    assert.equal((await get(world(), 'not-a-uuid')).status, 400);
    assert.equal((await get({ profiles: world().profiles })).status, 404);
    assert.equal((await get(world(), `${REQUEST}?generation=${TOKEN}`)).status, 409);
    assert.equal((await get(world(), REQUEST, { fail: ['user_deletion_requests'] })).status, 503);
  });
});
