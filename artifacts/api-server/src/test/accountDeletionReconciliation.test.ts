/** Units behind interrupted-deletion recovery: the receipt stamp, the identity
 * vendor journal, the schema holds, the read-only report and its admin route.
 * The same behaviour over real PostgreSQL and killed processes is in
 * db/accountDeletionInterruption.db.test.ts. Nothing here reaches a provider. */
import { after, before, describe, it } from 'node:test'; import './helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { _setTestClient } from '../lib/http.js';
import { _setTestServiceClient } from '../lib/supabase.js';
import router from '../routes/adminDeletionReconciliation.js';
import { caveatWarnings, earlierCounts, GENERATED_COPY_LEFT, inheritedCaveats, outcomesNotRecorded, readReceiptStamp, receiptStamp, RECEIPT_CAVEATS } from '../services/accountDeletion/receiptEvidence.js';
import { canBeCorrected, identityRedactionJournal, provesNotPerformed, redactionStates, refusalReason, refusalsEnded } from '../services/accountDeletion/identityRedactionJournal.js';
import { accountErasureHold, erasureHoldRefusal, GENERATED_DRAFT_MADE, OPERATOR_HOLDS, REFUSING_REFERENCES, UNCHECKED_RECORDS, UNSTARTED_CLAIM_RELEASED } from '../services/accountDeletion/erasureHolds.js';
import { LEDGER_READS, OWNED_READS, PRESENCE_READS, REFERENCE_READS, SERVICE_READS } from '../services/accountDeletion/erasureHoldReads.js';
import { readDeletionReconciliation, type DeletionReconciliation } from '../services/accountDeletion/DeletionReconciliation.js';
import { mustKeepReferences, requestProviderDeletionForUser, settleVendorCopies, unresolvedReferences } from '../services/identityVerification/providerErasure.js';
import { erasureUnconfirmed } from '../services/identityVerification/erasureReply.js';
import { closeReceipt, openReceipts, receiptMarks } from '../services/accountDeletion/openReceipts.js';
import { PaymentsLiveModeRefusedError } from '../lib/paymentsMode.js';
import { purgePathsFixture } from './helpers/mediaObjectPurgeFixture.js';

type Row = Record<string, any>;
const USER = 'aaaaaaaa-0000-4000-8000-000000000001', ADMIN = 'aaaaaaaa-0000-4000-8000-000000000002';
const REQUEST = 'cccccccc-0000-4000-8000-000000000001', GENERATION = 'bbbbbbbb-0000-4000-8000-000000000001', TOKEN = 'dddddddd-0000-4000-8000-000000000001';
const VERSION = '2026-12-18.3', KEEPS = '2026-12-18.6', JOURNAL = 'identity_redaction_requests';
/** One row of the record, as 4403 stores it. A refusal names its reason. */
const asked = (reference: string, phase: string, values: Row = {}): Row => ({ provider: 'stripe', reference, provider_mode: 'test', sequence: 1, phase, user_id: USER, reason: phase === 'not_performed' ? 'http_429' : null, nonce: `${reference}${phase}`, created_at: '2026-12-02T00:00:00Z', ...values });
/** A copy the vendor refused at each of these times. */
const refusedAt = (reference: string, reason: string, ...times: string[]): Row[] => times.flatMap((created_at, index) => ['dispatched', 'not_performed'].map(phase => asked(reference, phase, { sequence: index + 1, created_at, ...(phase === 'not_performed' ? { reason } : {}) })));

/** The PostgREST calls these modules make, over plain rows. A table in `fail`
 * answers an error; one named in `lose` commits the write and loses the reply.
 * One in `deny` is private, and one in `absent` does not exist. */
function store(rows: Record<string, Row[]>, options: { fail?: string[]; deny?: string[]; absent?: string[]; refuseWrites?: boolean; lose?: string[]; identity?: unknown; trail?: unknown; operator?: unknown; rpc?: Record<string, unknown>; onRead?: (table: string) => void } = {}) {
  const writes: Array<[string, Row]> = [];
  const broken = { message: 'synthetic outage', code: '08006' };
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = []; let inserted: Row | undefined, kept: Row[] | undefined, limit = Infinity, from = 0, single = false, counted = false; const orders: Array<[column: string, ascending: boolean]> = [];
    const run = () => {
      options.onRead?.(table);
      if (options.fail?.includes(table)) return { data: null, error: broken };
      if (options.deny?.includes(table)) return { data: null, error: { code: '42501', message: 'permission denied' } };
      if (options.absent?.includes(table)) return { data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } };
      if (inserted && options.refuseWrites) return { data: null, error: broken };
      const held = rows[table] ??= [];
      if (kept) { held.push(...kept.filter(row => !held.some(other => Object.keys(row).every(key => row[key] === other[key])))); return { data: null, error: null }; }
      if (inserted) {
        const key = table === JOURNAL ? ['provider', 'reference', 'sequence', 'phase'] : ['id'];
        if (held.some(row => key.every(column => row[column] === inserted![column]))) return { data: null, error: { code: '23505', message: 'duplicate key' } };
        held.push({ ...(table === JOURNAL ? { created_at: new Date().toISOString() } : {}), ...inserted }); writes.push([table, inserted]);
        return { data: null, error: options.lose?.includes(table) ? broken : null };
      }
      let found = held.filter(row => tests.every(test => test(row)));
      for (const [column, ascending] of [...orders].reverse()) found = [...found].sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (ascending ? 1 : -1));
      if (counted) return { data: null, count: found.length, error: null };
      found = found.slice(from, from + limit).map(row => structuredClone(row));
      return { data: single ? found[0] ?? null : found, error: null };
    };
    const query: any = {
      upsert: (list: Row[], { ignoreDuplicates }: { ignoreDuplicates: boolean }) => { assert.equal(ignoreDuplicates, true); kept = structuredClone(list); return query; },
      select: (_columns: string, more?: { count?: string; head?: boolean }) => { counted = more?.count === 'exact' && more.head === true; return query; }, insert: (row: Row) => { inserted = structuredClone(row); return query; },
      eq: (column: string, value: unknown) => { tests.push(row => row[column] === value); return query; },
      neq: (column: string, value: unknown) => { tests.push(row => row[column] !== value); return query; },
      not: (column: string, _is: 'is', value: unknown) => { tests.push(row => (row[column] ?? null) !== value); return query; },
      is: (column: string, value: unknown) => { tests.push(row => (row[column] ?? null) === value); return query; },
      gt: (column: string, value: any) => { tests.push(row => row[column] > value); return query; },
      in: (column: string, values: unknown[]) => { tests.push(row => values.includes(row[column])); return query; },
      order: (column: string, { ascending }: { ascending: boolean }) => { orders.push([column, ascending]); return query; },
      range: (first: number, last: number) => { from = first; limit = last - first + 1; return query; },
      limit: (count: number) => { limit = count; return query; },
      maybeSingle: () => { single = true; return query; },
      then: (done: any, failed: any) => Promise.resolve().then(run).then(done, failed),
    };
    return query;
  };
  const rpc = async (name: string, args: Row) => options.rpc && name in options.rpc ? { data: options.rpc[name], error: null }
    : name === 'account_trail_payment_open' ? options.trail === 'lost' ? { data: null, error: broken } : { data: options.trail ?? false, error: null }
    : name === 'account_trail_payment_needs_operator' ? options.operator === 'lost' ? { data: null, error: broken } : { data: options.operator ?? false, error: null }
    : name === 'lock_recoverable_account_identity' && options.identity !== undefined
    ? { data: options.identity, error: null } : name === 'media_permanent_purge_paths' ? purgePathsFixture(rows.media_assets, args) : { data: null, error: { message: `unexpected ${name}` } };
  return { client: { from, rpc, auth: { getUser: async () => ({ data: { user: { id: ADMIN } }, error: null }) } } as any, rows, writes };
}

describe('receipt stamp', () => {
  it('reads back every caveat it writes, in one order', () => {
    const none = { steps: [], warnings: [] };
    assert.equal(receiptStamp(VERSION, [], none), VERSION);
    const all = receiptStamp(VERSION, ['storage-unconfirmed', 'identity-requests-unrecorded', 'earlier-counts-unknown'], { steps: [{ step: 'request_provider_verification_deletion', ok: false }], warnings: [GENERATED_COPY_LEFT] });
    assert.deepEqual(readReceiptStamp(all), { version: VERSION, caveats: [...RECEIPT_CAVEATS], recordsCaveats: true, keepsReferences: false });
    assert.equal(receiptStamp(VERSION, [...RECEIPT_CAVEATS], none), all, 'a later clean attempt drops nothing');
    const refused = [{ step: 'delete_storage:post-media', ok: false }], unrecorded = [...refused, { step: 'record_storage_outcome', ok: false }];
    assert.equal(receiptStamp(VERSION, [], { steps: refused, warnings: [] }), `${VERSION}+storage-unconfirmed`);
    assert.equal(receiptStamp(VERSION, [], { steps: unrecorded, warnings: ['post media objects may remain in storage'] }), VERSION, 'its rows were kept, so the retry finds every object');
    assert.equal(receiptStamp(VERSION, ['storage-unconfirmed'], { steps: unrecorded, warnings: [] }), `${VERSION}+storage-unconfirmed`, 'what an earlier attempt lost stays lost');
    const unnamed = { steps: [{ step: 'collect_story_media_paths', ok: false }, ...refused, { step: 'confirm_file_names', ok: false }], warnings: ['story media objects may remain in storage'] };
    assert.deepEqual([receiptStamp(VERSION, [], unnamed), receiptStamp(VERSION, ['storage-unconfirmed'], unnamed)], [VERSION, `${VERSION}+storage-unconfirmed`], 'nothing that names a file was deleted');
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
  it('marks a draft that went without a yes of the AI provider, and none that stayed', () => {
    const stamp = (...warnings: string[]) => receiptStamp(VERSION, [], { steps: [{ step: 'erase_generated_media', ok: warnings.length === 1 }], warnings });
    assert.equal(stamp(GENERATED_COPY_LEFT), `${VERSION}+generated-copy-unconfirmed`);
    assert.equal(stamp('other', 'AI drafts of this person, pictures or videos, are left — the account deletion is unfinished; retry is safe. The AI provider did not confirm that it deleted its copy of a draft.'), VERSION, 'its row is there, and the next attempt asks again');
    assert.deepEqual(inheritedCaveats({ worker_version: `${VERSION}+generated-copy-unconfirmed`, retry_count: 1 }), ['generated-copy-unconfirmed'], 'no later attempt can settle it');
    assert.equal(receiptStamp(VERSION, ['generated-copy-unconfirmed'], { steps: [], warnings: caveatWarnings(['generated-copy-unconfirmed']) }), `${VERSION}+generated-copy-unconfirmed`);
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
    for (const [stamp, keeps] of [['2026-12-18.5', false], [KEEPS, true], ['2026-12-18.10', true], ['2027-01-01.1', true], [`${KEEPS}+made-up`, false], ['worker', false]] as const) assert.equal(readReceiptStamp(stamp).keepsReferences, keeps, stamp);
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
  const target = { provider: 'stripe', reference: 'vs_synthetic', mode: 'test' }, named = { provider: 'stripe', reference: 'vs_synthetic' };
  const phases = (rows: Row[]) => rows.map(({ sequence, phase }) => `${sequence}:${phase}`);
  const status = (httpStatus: number) => Object.assign(new Error('synthetic'), { httpStatus });

  it('records the intent before it sends and the answer after', async () => {
    const db = store({}), seen: string[][] = [];
    await identityRedactionJournal(db.client, USER).once(target, async () => { seen.push(phases(db.rows[JOURNAL]!)); });
    assert.deepEqual([seen, phases(db.rows[JOURNAL]!)], [[['1:dispatched']], ['1:dispatched', '1:accepted']]);
    assert.ok(db.writes.every(([table, row]) => table === JOURNAL && row.user_id === USER && row.provider_mode === 'test'));
    let again = 0;
    await identityRedactionJournal(db.client, USER).once(target, async () => { again++; });
    assert.equal(again, 0, 'accepted is final');
  });
  it('never sends again after silence, and may after proof of refusal', async () => {
    for (const [error, sends, left] of [[new Error('socket hang up'), 1, ['1:dispatched']], [status(503), 1, ['1:dispatched']], [status(409), 1, ['1:dispatched']],
      [erasureUnconfirmed('Stripe Identity'), 1, ['1:dispatched']], [status(400), 2, ['1:dispatched', '1:not_performed', '2:dispatched', '2:accepted']], [Object.assign(new Error('x'), { notSent: true }), 2, ['1:dispatched', '1:not_performed', '2:dispatched', '2:accepted']]] as const) {
      const db = store({}); let sent = 0;
      const attempt = () => identityRedactionJournal(db.client, USER).once(target, async () => { if (++sent === 1) throw error; });
      await assert.rejects(attempt());
      const outstanding = await identityRedactionJournal(db.client, USER).outstanding();
      assert.deepEqual(outstanding, [target]);
      await attempt().catch(() => {});
      assert.deepEqual([sent, phases(db.rows[JOURNAL]!)], [sends, left]);
    }
    assert.deepEqual([408, 409, 429, 404, 500].map(code => provesNotPerformed(status(code))), [false, false, true, true, false]);
  });
  it('keeps why nothing was erased, in one word that names nobody', async () => {
    for (const [error, reason] of [[status(401), 'http_401'], [Object.assign(new Error('for vs_synthetic'), { notSent: true, reason: 'other_mode' }), 'other_mode'], [Object.assign(new Error('x'), { notSent: true, reason: 'vs_Synthetic 1' }), 'not_sent'],
      [new PaymentsLiveModeRefusedError({ provider: 'stripe', refusal: 'live_event_not_allowed', liveAllowed: false }), 'not_sent'], [status(500), null], [new Error('http_400'), null], [null, null]] as const) assert.equal(refusalReason(error), reason);
    const db = store({});
    await assert.rejects(identityRedactionJournal(db.client, USER).once(target, async () => { throw status(403); }));
    assert.deepEqual(db.rows[JOURNAL]!.map(({ reason }) => reason), [null, 'http_403']);
  });
  it('ends a refusal after three tries, and gives our own side three days to put it right', async () => {
    const at = (...days: number[]) => days.map(day => new Date(Date.parse('2026-12-02T00:00:00Z') + day * 86_400_000).toISOString());
    for (const [told, rows, ended] of [
      ['two, however far apart', refusedAt('vs_synthetic', 'http_400', ...at(0, 30)), false], ['three on one day for what only the vendor decides', refusedAt('vs_synthetic', 'http_404', ...at(0, 0, 0)), true],
      ['three on one day for a wrong key', refusedAt('vs_synthetic', 'http_401', ...at(0, 0, 0)), false], ['ten within three days', refusedAt('vs_synthetic', 'http_429', ...at(0, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4, 2.9)), false],
      ['three over three days', refusedAt('vs_synthetic', 'http_403', ...at(0, 1, 3)), true], ['never sent at all', refusedAt('vs_synthetic', 'provider_not_usable', ...at(0, 1, 3)), true],
      ['an older worker kept no reason', refusedAt('vs_synthetic', 'not_recorded', ...at(0, 0, 0)), false],
      ['two of the vendor and one of ours on one day', [...refusedAt('vs_synthetic', 'http_400', ...at(0, 0)), asked('vs_synthetic', 'dispatched', { sequence: 3 }), asked('vs_synthetic', 'not_performed', { sequence: 3, reason: 'http_429' })], false],
    ] as Array<[string, Row[], boolean]>) {
      const db = store({ [JOURNAL]: structuredClone(rows) }), journal = identityRedactionJournal(db.client, USER); let sent = 0;
      assert.equal(refusalsEnded(redactionStates(rows as never)[0]!.refusals), ended, told);
      assert.deepEqual((await journal.standing()).map(({ state, ended }) => [state, ended]), [['not_performed', ended]], told);
      const tried = await journal.once(target, async () => { sent++; }).then(() => 'asked', (error: Error) => error.message);
      assert.equal(sent, ended ? 0 : 1, told); if (ended) assert.match(tried, /refused \d+ times \(\w+\); not sent again/);
    }
    assert.deepEqual(['http_401', 'http_403', 'http_429', 'not_sent', 'other_mode', 'http_400', 'http_404', 'http_422'].map(canBeCorrected), [true, true, true, true, true, false, false, false]);
  });
  it('sends nothing unless its own intent is stored', async () => {
    let sent = 0; const send = async () => { sent++; };
    await assert.rejects(identityRedactionJournal(store({}, { fail: [JOURNAL] }).client, USER).once(target, send));
    assert.equal(sent, 0, 'no readable history, no send');
    // Both workers read an empty history; only one owns the row.
    const db = store({}), workers = [0, 1].map(() => identityRedactionJournal(db.client, USER));
    await Promise.all(workers.map(worker => worker.outstanding()));
    const outcomes = await Promise.allSettled(workers.map(worker => worker.once(target, send)));
    assert.deepEqual([sent, outcomes.filter(({ status }) => status === 'rejected').length], [1, 1]);
  });
  it('proves a write whose reply was lost, and reads no guess from a damaged record', async () => {
    const db = store({}, { lose: [JOURNAL] }); let sent = 0;
    await identityRedactionJournal(db.client, USER).once(target, async () => { sent++; });
    assert.deepEqual([sent, phases(db.rows[JOURNAL]!)], [1, ['1:dispatched', '1:accepted']]);
    for (const damage of [{ phase: 'maybe' }, { reference: '' }, { provider: null }, { sequence: 0 }, { created_at: null }, { created_at: 'soon' }, { reason: 'http_400' }, { phase: 'not_performed', reason: null }]) assert.throws(() => redactionStates([asked('vs_synthetic', 'dispatched', damage) as never]), /unreadable/, JSON.stringify(damage));
    assert.throws(() => redactionStates([null as never]));
  });
  it('stores whichever answer it heard as soon as a write goes through, and names one that never did', async () => {
    const status = (httpStatus: number) => Object.assign(new Error('synthetic'), { httpStatus });
    for (const answer of ['accepted', 'not_performed'] as const) for (const [refusals, atOnce, atLast] of [[1, true, true], [2, true, true], [3, false, true], [99, false, false]] as const) {
      const options: Parameters<typeof store>[1] = {}, db = store({}, options), journal = identityRedactionJournal(db.client, USER), { from } = db.client;
      let left = 0; db.client.from = (table: string) => { const query = from(table), insert = query.insert; query.insert = (row: Row) => { options.refuseWrites = left-- > 0; return insert(row); }; return query; };
      const asked = journal.once(target, async () => { left = refusals; if (answer === 'not_performed') throw status(429); });
      await (answer === 'accepted' ? asked : assert.rejects(asked));
      const told = `${answer} after ${refusals} failed writes`, kept = (stored: boolean) => ['1:dispatched', ...(stored ? [`1:${answer}`] : [])];
      assert.deepEqual(phases(db.rows[JOURNAL]!), kept(atOnce), told);
      // What this attempt heard counts for it. A refusal it could not store does not: the next attempt would not ask again.
      assert.deepEqual(await journal.standing(), [{ ...named, state: answer === 'accepted' || atLast ? answer : 'dispatched', ended: false }], told);
      assert.deepEqual([phases(db.rows[JOURNAL]!), await journal.unstored()], [kept(atLast), atLast ? [] : [{ ...named, answer }]], told);
      options.refuseWrites = false; let again = 0;
      await identityRedactionJournal(store(db.rows).client, USER).once(target, async () => { again++; }).catch(() => {});
      assert.equal(again, answer === 'not_performed' && atLast ? 1 : 0, `${told}: only a stored refusal may be asked again`);
    }
  });
  it('lets the identity go once every copy it can name was asked for, and keeps what never got an answer', async () => {
    const row = (phase: string, reference = 'vs_synthetic') => asked(reference, phase);
    const verification = (values: Row) => ({ id: 'v', user_id: USER, provider: 'stripe', provider_verification_ref: null, provider_session_id: null, ...values });
    let kept: Row[] = [];
    const settled = async (rows: Record<string, Row[]>, options: Parameters<typeof store>[1] = {}) => { const db = store({ identity_copies_unconfirmed: [], ...rows }, options);
      const outcome = await settleVendorCopies(db.client, USER, identityRedactionJournal(db.client, USER)).then(count => count, (error: Error) => error.message); kept = db.rows.identity_copies_unconfirmed!; return outcome; };
    const sent = row('dispatched'), done = [sent, row('accepted')];
    assert.equal(await settled({}), 0);
    assert.equal(await settled({ [JOURNAL]: done, identity_verifications: [verification({ provider_session_id: 'vs_synthetic' })] }), 0, 'its row may outlive the answer');
    assert.equal(await settled({ identity_verifications: [verification({}), verification({ provider: 'mock', provider_session_id: 'mock_1', provider_verification_ref: 'mockref_1' })] }), 0, 'nothing is held anywhere for these'); assert.deepEqual(kept, []);
    assert.equal(await settled({ [JOURNAL]: done, identity_verifications: [verification({ provider: 'persona', provider_session_id: 'vs_synthetic' })] }), 'identity_copy_unsettled:not_erased', 'the same id at another vendor is another copy');
    assert.equal(await settled({ [JOURNAL]: [sent] }), 1); assert.deepEqual(kept, [{ provider: 'stripe', reference: 'vs_synthetic' }], 'and nothing beside it');
    assert.equal(await settled({ [JOURNAL]: [sent], identity_copies_unconfirmed: [{ provider: 'stripe', reference: 'vs_synthetic' }] }), 1); assert.equal(kept.length, 1, 'an earlier attempt may have kept it');
    assert.equal(await settled({ [JOURNAL]: [sent] }, { fail: ['identity_copies_unconfirmed'] }), 'identity_copy_unsettled:not_kept');
    assert.equal(await settled({ [JOURNAL]: [sent, row('not_performed')] }), 'identity_copy_unsettled:not_erased');
    const ended = (reference: string) => refusedAt(reference, 'http_404', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z');
    assert.equal(await settled({ [JOURNAL]: ended('vs_synthetic') }), 1, 'a refusal is no confirmation either, so it ends like silence'); assert.deepEqual(kept, [{ provider: 'stripe', reference: 'vs_synthetic' }]);
    assert.equal(await settled({ [JOURNAL]: [...ended('vs_2'), ...refusedAt('vs_3', 'http_401', '2026-12-02T00:00:00Z')] }), 'identity_copy_unsettled:not_erased', 'one may still be asked for');
    assert.equal(await settled({ [JOURNAL]: [...ended('vs_2'), row('dispatched', 'vs_3'), ...done] }), 2); assert.deepEqual(kept.map(({ reference }) => reference), ['vs_2', 'vs_3']);
    assert.equal(await settled({ [JOURNAL]: done, identity_verifications: [verification({ provider_session_id: 'vs_later' })] }), 'identity_copy_unsettled:not_erased', 'never asked for');
    assert.equal(await settled({ [JOURNAL]: [...done, row('dispatched', 'vs_2'), row('dispatched', 'vs_3'), row('not_performed', 'vs_3')] }), 'identity_copy_unsettled:not_erased'); assert.deepEqual(kept, [], 'the next attempt keeps it, once nothing is left to ask');
    for (const table of [JOURNAL, 'identity_verifications']) assert.match(String(await settled({ [JOURNAL]: done }, { fail: [table] })), /could not be read/);
  });
  it('asks by the session while the vendor has reported nothing, and never asks about a mock', async () => {
    const asked: string[] = [], provider = { name: 'stripe', requestProviderDeletion: async (reference: string) => { asked.push(reference); } } as any;
    const db = store({ identity_verifications: [
      { id: '1', user_id: USER, provider: 'stripe', provider_session_id: 'vs_open', provider_verification_ref: null }, { id: '2', user_id: USER, provider: 'stripe', provider_session_id: 'vs_empty', provider_verification_ref: '' },
      { id: '3', user_id: USER, provider: 'stripe', provider_session_id: 'vs_old', provider_verification_ref: 'vs_reported' }, { id: '4', user_id: USER, provider: 'stripe', provider_session_id: null, provider_verification_ref: null },
      { id: '5', user_id: USER, provider: 'mock', provider_session_id: 'mock_1', provider_verification_ref: null }] });
    let read: string[] = [];
    const result = await requestProviderDeletionForUser(db.client, USER, () => provider, identityRedactionJournal(db.client, USER), ids => { read = ids; });
    assert.deepEqual(read, ['1', '2', '3', '4', '5'], 'only these rows were considered, so only these may be deleted');
    assert.deepEqual([asked, result.refs], [['vs_open', 'vs_empty', 'vs_reported'], ['vs_open', 'vs_empty', 'vs_reported']]);
    const mocked = store({ identity_verifications: [{ id: '5', user_id: USER, provider: 'mock', provider_session_id: 'mock_1' }] });
    assert.deepEqual(await requestProviderDeletionForUser(mocked.client, USER, () => { throw new Error('the production factory refuses the mock'); }), { refs: [], requested: 0 });
  });
  it('refuses contradictory, incomplete or out-of-order vendor attempts before any repeat send', async () => {
    const row = (sequence: number, phase: string) => asked('vs_synthetic', phase, { sequence });
    const sent = row(1, 'dispatched'), no = row(1, 'not_performed'), yes = row(1, 'accepted');
    const next = row(2, 'dispatched');
    for (const rows of [[sent, no, yes], [yes, sent, no], [no], [sent, next], [yes, sent, next],
      [sent, no, row(3, 'dispatched')], [row(Number.MAX_SAFE_INTEGER + 1, 'dispatched')]]) {
      let calls = 0;
      const journal = identityRedactionJournal(store({ [JOURNAL]: rows }).client, USER);
      await assert.rejects(journal.once(target, async () => { calls++; }), /unreadable/);
      assert.equal(calls, 0);
    }
    assert.deepEqual(redactionStates([next, no, sent] as never).map(({ sequence, state, refusals }) => [sequence, state, refusals.length]), [[2, 'dispatched', 1]]);
  });
  it('covers a reference whose verification row is already gone, and names only what is unresolved', async () => {
    const db = store({ identity_verifications: [{ id: '1', user_id: USER, provider: 'stripe', provider_verification_ref: 'vs_kept' }],
      [JOURNAL]: [asked('vs_gone', 'dispatched')] });
    const sent: string[] = [];
    const provider = { name: 'stripe', requestProviderDeletion: async (reference: string) => { sent.push(reference); } } as any;
    const error = await requestProviderDeletionForUser(db.client, USER, () => provider, identityRedactionJournal(db.client, USER)).then(() => null, (reason: unknown) => reason);
    assert.deepEqual([sent, unresolvedReferences(error), mustKeepReferences(error)], [['vs_kept'], ['vs_gone'], false]);
  });
  it('says when a row is the only thing that still names a reference', async () => {
    const rows = () => ({ identity_verifications: [{ id: '1', user_id: USER, provider: 'stripe', provider_verification_ref: 'vs_kept' }, { id: '2', user_id: USER, provider: 'stripe', provider_verification_ref: 'vs_kept' }] });
    const ask = async (options: Parameters<typeof store>[1], unrecorded = false) => {
      const db = store(rows(), options), asked: string[] = [], provider = { name: 'stripe', requestProviderDeletion: async (reference: string) => { asked.push(reference); } } as any;
      const error = await requestProviderDeletionForUser(db.client, USER, () => provider, identityRedactionJournal(db.client, USER, unrecorded)).then(() => null, (reason: unknown) => reason);
      return { asked, keep: mustKeepReferences(error), refs: unresolvedReferences(error), recorded: phases(db.rows[JOURNAL] ?? []) };
    };
    const askTwo = async () => {
      const options: Parameters<typeof store>[1] = {}, db = store({ identity_verifications: ['vs_a', 'vs_b'].map(reference => ({ id: reference, user_id: USER, provider: 'stripe', provider_verification_ref: reference })) }, options), asked: string[] = [];
      const journal = identityRedactionJournal(db.client, USER);
      const once: typeof journal.once = (target, send) => { options.refuseWrites = target.reference === 'vs_a'; return journal.once(target, send); };
      const provider = { name: 'stripe', requestProviderDeletion: async (reference: string) => { asked.push(reference); throw new Error('synthetic 503'); } } as any;
      const error = await requestProviderDeletionForUser(db.client, USER, () => provider, { ...journal, once }).then(() => null, (reason: unknown) => reason);
      return { asked, keep: mustKeepReferences(error), refs: unresolvedReferences(error) };
    };
    assert.deepEqual(await ask({}), { asked: ['vs_kept'], keep: false, refs: [], recorded: ['1:dispatched', '1:accepted'] }, 'two rows with one reference ask once');
    assert.deepEqual(await ask({ fail: ['identity_verifications'] }), { asked: [], keep: true, refs: [], recorded: [] });
    assert.deepEqual(await ask({ fail: [JOURNAL] }), { asked: [], keep: true, refs: [], recorded: [] });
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
      const attempt = (factory: () => any, journaled = true) => requestProviderDeletionForUser(db.client, USER, factory, journaled ? identityRedactionJournal(db.client, USER) : undefined).then(() => null, (reason: unknown) => reason);
      const failed = await attempt(unusable);
      assert.deepEqual([asked, unresolvedReferences(failed), phases(db.rows[JOURNAL]!)], [[], ['inq_1'], ['1:dispatched', '1:not_performed']]);
      assert.deepEqual(unresolvedReferences(await attempt(unusable, false)), ['inq_1'], 'named without a journal too');
      assert.equal(await attempt(vendor('persona')), null);
      assert.deepEqual([asked, phases(db.rows[JOURNAL]!)], [['persona inq_1'], ['1:dispatched', '1:not_performed', '2:dispatched', '2:accepted']]);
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
    assert.deepEqual(new Set([...Object.entries(REFERENCE_READS), ...Object.entries(SERVICE_READS)].flatMap(([table, columns]) => Object.keys(columns).map(column => `${table}.${column}`))), listed);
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
  it('holds a dispute until it is resolved, whichever record still says so', async () => {
    const held = (booking: Row, ...disputes: Row[]) => accountErasureHold(store({ rent_buddy_bookings: [{ id: 'b', traveler_id: USER, buddy_id: 'p', status: 'completed', ...booking }, { id: 'other', traveler_id: ADMIN, buddy_id: 'p', status: 'disputed' }],
      rent_buddy_disputes: [{ id: 'theirs', booking_id: 'other', status: 'open' }, ...disputes] }).client, USER);
    assert.equal(await held({}), null, "another person's dispute is not theirs");
    for (const status of ['resolved', 'closed']) assert.equal(await held({}, { id: 'd', booking_id: 'b', status }), null, status);
    for (const status of ['open', 'reviewing']) assert.equal(await held({}, { id: 'd', booking_id: 'b', status }), 'erasure_held:open_dispute', status);
    for (const status of ['disputed', 'no_show_pending']) assert.equal(await held({ status }), 'erasure_held:open_dispute', `${status}: writing the dispute itself failed`);
    assert.equal(await accountErasureHold(store({ rent_buddy_bookings: [{ id: 'b', traveler_id: USER, buddy_id: 'p', status: 'completed' }] }, { fail: ['rent_buddy_disputes'] }).client, USER), 'erasure_hold_unreadable');
  });
  it('stops when a hold cannot be read, and says so plainly', async () => {
    for (const table of ['creator_attributions', 'reports', 'shared_moment_contributions', entry('rent_buddy_reviews', 'reviewee_id').owned]) assert.equal(await accountErasureHold(store({}, { fail: [table] }).client, USER), 'erasure_hold_unreadable', table);
    const buddy = { rent_buddy_profiles: [{ id: 'p', user_id: USER }] };
    assert.equal(await accountErasureHold(store(buddy, { deny: ['rab_rescue_responses'] }).client, USER), 'erasure_hold_not_permitted');
    assert.equal(await accountErasureHold(store(buddy, { deny: ['rab_rescue_responses'], fail: ['reports'] }).client, USER), 'erasure_hold_unreadable', 'an outage may still clear');
    const trust = (options: Parameters<typeof store>[1]) => accountErasureHold(store({ trust_events: [{ id: 't', user_id: USER }] }, options).client, USER);
    assert.deepEqual([await trust({}), await trust({ absent: ['trust_restrictions'] }), await trust({ fail: ['trust_restrictions'] }), await trust({ deny: ['trust_restrictions'] })], [null, null, 'erasure_hold_unreadable', 'erasure_hold_not_permitted'], 'the trust service answers for its own table');
    assert.equal(await accountErasureHold(store({ ...buddy, creator_attributions: [{ id: '1', beneficiary_user_id: USER }] }, { deny: ['rab_rescue_responses'] }).client, USER), 'erasure_held:ledger_records', 'a hold that was found is still named');
    const refused = (error: string, before: Row[] = []) => erasureHoldRefusal({ ok: false, steps: [...before, { error }] });
    assert.match(refused('erasure_held:ledger_records,report_evidence')!, /: ledger records, report evidence\. This attempt erased nothing\. An earlier attempt may/);
    assert.match(refused('erasure_hold_unreadable')!, /could not be read\. This attempt erased nothing\./);
    assert.match(refused('earlier_evidence_unreadable')!, /earlier attempt could not confirm could not be read\. This attempt erased nothing\./);
    assert.match(refused('erasure_hold_not_permitted')!, /Trying again will not help/);
    assert.equal(refused('terminal_dispatch_unverified'), null);
    assert.equal(refused('erasure_held:ledger_records', [{}]), null, 'a later check, after content may be gone');
    assert.match(refused('erasure_held:trail_payment')!, /Trail payment.*This attempt erased nothing/); assert.doesNotMatch(refused('erasure_held:trail_payment')!, /owner decides/);
    assert.match(refused('erasure_held:open_dispute')!, /: open dispute\. A dispute stops holding the account once it is resolved\. A reported no-show counts as one until it is settled\. The admin tools can only resolve one on a booking marked disputed.*This attempt erased nothing/);
    assert.match(erasureHoldRefusal({ ok: false, steps: [{ step: 'check_erasure_holds', error: 'erasure_held:ledger_records' }, { step: 'finalize_execution_claim', error: 'x' }] })!, /ledger records\..*may still be held\. Read the reconciliation report before another attempt\.$/);
    assert.equal(erasureHoldRefusal({ ok: false, steps: [{ step: 'authorize_permanent_deletion', error: 'x' }, { step: 'finalize_execution_claim', error: 'x' }] }), null);
  });
  it('holds for a booking under way on either side, and tells it apart from what the owner still has to decide', async () => {
    const world = (status: string, side: 'traveler' | 'buddy') => ({ rent_buddy_profiles: [{ id: 'p', user_id: side === 'buddy' ? USER : ADMIN }], rent_buddy_bookings: [{ id: 'b', buddy_id: 'p', traveler_id: side === 'buddy' ? ADMIN : USER, status }] });
    for (const status of ['confirmed', 'scheduled', 'in_progress', 'completed_pending_traveler_confirmation']) {
      assert.equal(await accountErasureHold(store(world(status, 'traveler')).client, USER), 'erasure_held:buddy_booking', status);
      assert.equal(await accountErasureHold(store(world(status, 'buddy')).client, USER), 'erasure_held:buddy_booking,rent_a_buddy_records', status);
    }
    // Not agreed yet, or over. A request goes with the account, and nobody can agree it once the claim is made.
    for (const status of ['pending', 'requested', 'completed', 'cancelled', 'declined', 'expired', 'cancelled_by_traveler', 'cancelled_by_buddy']) assert.equal(await accountErasureHold(store(world(status, 'traveler')).client, USER), null, status);
    for (const table of ['rent_buddy_bookings', 'rent_buddy_profiles']) assert.equal(await accountErasureHold(store(world('scheduled', 'traveler'), { fail: [table] }).client, USER), 'erasure_hold_unreadable', 'what cannot be read is not a no');
    const words = (holds: string) => erasureHoldRefusal({ ok: false, steps: [{ step: 'authorize_permanent_deletion', error: `erasure_held:${holds}` }] })!;
    assert.match(words('buddy_booking'), /^This person has a Buddy booking.*finished or cancelled first\. This attempt erased nothing\./); assert.doesNotMatch(words('buddy_booking'), /owner decides/);
    assert.match(words('buddy_booking,rent_a_buddy_records'), /cancelled first\. These records cannot be deleted until the owner decides what happens to them: rent a buddy records\. This attempt/);
  });
  it('holds for a Trail payment that has no end yet, and takes nothing but a plain no for no', async () => {
    assert.equal(await accountErasureHold(store({}, { trail: false }).client, USER), null);
    assert.equal(await accountErasureHold(store({}, { trail: true }).client, USER), 'erasure_held:trail_payment');
    for (const trail of ['lost', null, 'false', 0, []]) assert.equal(await accountErasureHold(store({}, { rpc: { account_trail_payment_open: trail === 'lost' ? undefined : trail } }).client, USER), 'erasure_hold_unreadable', JSON.stringify(trail));
    assert.equal(await accountErasureHold(store({}, { trail: 'lost' }).client, USER), 'erasure_hold_unreadable');
  });
  it('holds for a Trail payment that was taken and that an operator still has to settle, and takes nothing but a plain no for no', async () => {
    assert.equal(await accountErasureHold(store({}, { operator: true }).client, USER), 'erasure_held:trail_payment_operator');
    assert.equal(await accountErasureHold(store({}, { operator: true, trail: true }).client, USER), 'erasure_held:trail_payment,trail_payment_operator');
    // A database without 4411 gives no answer. That is no permission.
    for (const operator of ['lost', null, 'false', 0, []]) assert.equal(await accountErasureHold(store({}, { rpc: { account_trail_payment_needs_operator: operator === 'lost' ? undefined : operator } }).client, USER), 'erasure_hold_unreadable', JSON.stringify(operator));
    assert.equal(await accountErasureHold(store({}, { operator: 'lost' }).client, USER), 'erasure_hold_unreadable');
    const words = (holds: string) => erasureHoldRefusal({ ok: false, steps: [{ step: 'authorize_permanent_deletion', error: `erasure_held:${holds}` }] })!, open = /Trail payment that is still open/, taken = /was taken and is not settled yet\. Usually an operator has to settle it/;
    assert.match(words('trail_payment_operator'), taken); assert.doesNotMatch(words('trail_payment_operator'), open); assert.doesNotMatch(words('trail_payment'), taken); assert.match(words('trail_payment'), open);
    // What ends it, and what closing a case does not end.
    assert.match(words('trail_payment_operator'), /asked to withdraw and that is paused.*went back twice.*ends once an operator closes the case.*For money that did not arrive, closing the case is not enough\. That ends once the payment provider reports it as returned, or an operator records that they sent it back by hand\./);
    // A credit that nobody asked for is not on the operators' list, so the words must not end there: what becomes of it, where it is found, and what an operator can do.
    assert.match(words('trail_payment_operator'), /If the payment is not on that list, the carrier credited money that this person never asked for\. Usually nobody has to do anything then: it goes back by itself about a day after it was first on record.*Only one credit of a payment goes back like that\. A later one, and one that could not go back for a week, comes onto the list by itself about a week after that day, unless a dispute is open\. Until then a search for this person's id finds it on that screen\./);
    assert.match(words('trail_payment_operator'), /settled by hand before that, an operator takes it over there first, then sends the money, then records it\. Do not refund it at the payment provider: that does not end this/);
    assert.doesNotMatch(words('trail_payment_operator'), /no operator can|only this person can/);
    assert.doesNotMatch(words('trail_payment,trail_payment_operator'), /owner decides/); assert.match(words('trail_payment_operator,ledger_records'), /owner decides what happens to them: ledger records\./);
  });
  // The person cannot get into the app any more, so these words are all that anybody has. The credit goes back in each of these states.
  it('says of a credit that nobody asked for that it goes back by itself, before the claim, after it and once the content is gone, and each time what became of the account', () => {
    const error = 'erasure_held:trail_payment_operator', said = (...steps: Array<{ step: string; error?: string }>) => erasureHoldRefusal({ ok: false, steps })!;
    const before = said({ step: 'authorize_permanent_deletion', error }), claimed = said({ step: 'check_erasure_holds', error }), late = said({ step: 'anonymise_profile' }, { step: 'prepare_auth_deletion', error });
    for (const words of [before, claimed, late]) { assert.ok(words.startsWith(`${OPERATOR_HOLDS} `), words); assert.match(words, /goes back by itself .*, also while this deletion waits and when the content is already gone\./); }
    const closed = /can no longer be recovered/, nothing = / This attempt erased nothing\. /, content = / This attempt already erased content, .* The sign-in identity is still there/;
    assert.match(before, nothing); assert.doesNotMatch(before, closed); assert.match(claimed, nothing); assert.match(claimed, closed);
    assert.match(late, content); assert.match(late, closed); assert.doesNotMatch(late, nothing);
  });
  it('says why it stopped before the rows that name the files, and that another attempt reads them again', () => {
    const words = (...steps: Array<{ step: string; error?: string }>) => erasureHoldRefusal({ ok: false, steps })!;
    const unread = words({ step: 'collect_story_media_paths', error: 'x' }, { step: 'confirm_file_names', error: 'file_names_unread:story media,review photo' });
    assert.match(unread, /could be read: story media, review photo\..*rows that name their files were kept\. Start another reviewed attempt/); assert.match(unread, /already erased content/);
    const unkept = words({ step: 'record_storage_outcome', error: 'synthetic outage' });
    assert.match(unkept, /rows that name those files were kept\. Start another reviewed attempt/); assert.doesNotMatch(unkept, /synthetic/);
  });
  it('gives the reasons why AI drafts are left as they are, and names one that came too late', () => {
    const words = (step: string, error?: string) => erasureHoldRefusal({ ok: false, steps: [{ step: 'close_account' }, { step, error }] });
    assert.match(words('erase_generated_media', 'SYNTHETIC reason. And another one.')!, /^SYNTHETIC reason\. And another one\. This attempt already erased content, so the account can no longer be recovered\./);
    for (const step of ['confirm_account_media_before_auth', 'prepare_auth_deletion']) {
      assert.match(words(step, GENERATED_DRAFT_MADE)!, /^An AI draft of this person, a picture or a video, was made while this attempt ran, or could not be ruled out\. Start another reviewed attempt, which takes it as well\. This attempt already erased content/, step);
      assert.equal(words(step, 'Account Media cleanup unconfirmed; retry required'), null, 'and gives no reason it does not have');
    }
  });
  it('says that recovery is closed exactly where the claim came first', async () => {
    const closed = /account can no longer be recovered/, words = (...steps: Array<{ step: string; error?: string }>) => erasureHoldRefusal({ ok: false, steps })!;
    for (const error of ['erasure_held:ledger_records', 'erasure_hold_unreadable', 'erasure_hold_not_permitted']) {
      assert.doesNotMatch(words({ step: 'authorize_permanent_deletion', error }), closed, 'nothing claimed the request');
      const after = words({ step: 'check_erasure_holds', error });
      assert.match(after, closed); assert.match(after, /This attempt erased nothing/);
    }
    assert.match(words({ step: 'read_earlier_attempt', error: 'earlier_evidence_unreadable' }), closed);
    const released = words({ step: 'authorize_permanent_deletion', error: UNSTARTED_CLAIM_RELEASED });
    assert.match(released, closed); assert.match(released, /ready for another reviewed attempt\. This attempt erased nothing/);
    const content = { step: 'anonymise_profile' }, late = (step: string, error: string) => words(content, { step, error });
    for (const text of [late('prepare_auth_deletion', 'erasure_held:ledger_records'), late('confirm_identity_provider_erasure', 'identity_copy_unsettled:not_erased')]) {
      assert.match(text, closed); assert.match(text, /already erased content/); assert.doesNotMatch(text, /erased nothing/);
    }
    assert.equal(late('prepare_auth_deletion', 'Auth dispatch was not newly authorized; reconcile the existing receipt'), null);
    assert.equal(late('anonymise_profile', 'x'), null);
  });
  it('tells a provider that can be asked again apart from a reference that could not be kept', async () => {
    const stopped = (error: string) => erasureHoldRefusal({ ok: false, steps: [{ step: 'anonymise_profile' }, { step: 'confirm_identity_provider_erasure', error }] })!;
    const unkept = /could not be kept.*without asking again/, again = /start another reviewed attempt, which asks again/;
    assert.match(stopped('identity_copy_unsettled:not_kept'), unkept); assert.doesNotMatch(stopped('identity_copy_unsettled:not_kept'), again);
    assert.match(stopped('identity_copy_unsettled:not_erased'), again); assert.doesNotMatch(stopped('identity_copy_unsettled:not_erased'), unkept);
    assert.match(stopped('Identity redaction records could not be read'), /could not be read\. Try again later/);
  });
});

const receipt = (values: Row = {}): Row => ({ deletion_request_id: REQUEST, user_id: USER, status: 'pending', requested_at: '2026-12-01T00:00:00Z', completed_at: null, failure_code: null,
  retry_count: 0, execution_token: null, execution_started_at: null, execution_subject_id: null, recovery_generation: GENERATION, recovery_verified: true, deleted_counts: null, tombstoned_counts: null, policy_version: null, worker_version: null, ...values });
const claimed = { status: 'executing', execution_token: TOKEN };
const RECORD = { version: 1, size_bytes: 1, storage_bucket: 'post-media' }, dispatched = { ...claimed, execution_subject_id: USER, failure_code: 'auth_delete_dispatched', worker_version: VERSION, deleted_counts: { posts: 2, media_assets: 0, media_events: 1 } };
const world = (values: Row = {}, rows: Record<string, Row[]> = {}) => ({ user_deletion_requests: [receipt(values)], profiles: [{ id: USER, role: 'user' }, { id: ADMIN, role: 'admin' }], ...rows });

describe('deletion report', () => {
  async function read(rows: Record<string, Row[]>, options: Parameters<typeof store>[1] = {}): Promise<DeletionReconciliation> {
    const db = store(rows, { absent: Object.values(UNCHECKED_RECORDS), ...options }), result = await readDeletionReconciliation(db.client, REQUEST);
    assert.equal(result.kind, 'ok'); assert.deepEqual(db.writes, [], 'a report writes nothing');
    return (result as { report: DeletionReconciliation }).report;
  }
  const fence = { media_event_erasure_fences: [{ user_id: USER }] };
  const noProfile = { profiles: [{ id: ADMIN, role: 'admin' }] };

  it('says of a request that could go on that this server has deletion switched off', async () => {
    const failed = { status: 'failed', retry_count: 1, worker_version: VERSION };
    try {
      for (const value of ['', 'false', 'TRUE']) {
        process.env.ACCOUNT_DELETION_ENABLED = value;
        for (const row of [{}, failed]) { const found = await read(world(row)); assert.equal(found.nextAction, 'review_and_execute'); assert.match(found.decisionNeeded!, /switched off on this server.*Whoever runs the server decides that, not the app/, value); }
        for (const row of [{ status: 'cancelled' }, claimed]) assert.doesNotMatch((await read(world(row))).decisionNeeded ?? '', /switched off/, 'no attempt would start there anyway');
      }
    } finally { process.env.ACCOUNT_DELETION_ENABLED = 'true'; }
    assert.equal((await read(world())).decisionNeeded, null);
  });

  it('names each phase, the next safe action and whether a decision is owed', async () => {
    const cases: Array<[string, Record<string, Row[]>, Parameters<typeof store>[1], string, boolean]> = [
      ['pending', world(), {}, 'review_and_execute', false],
      ['pending', world(), { absent: [] }, 'review_and_execute', true],
      ['pending', world({}, { creator_attributions: [{ id: '1', beneficiary_user_id: USER }] }), {}, 'resolve_hold_then_review', true],
      ['pending', world(), { fail: ['reports'] }, 'wait_then_refresh', true], ['pending', world(), { trail: true }, 'resolve_hold_then_review', true], ['pending', world(), { operator: true }, 'resolve_hold_then_review', true], ['pending', world(), { operator: 'lost' }, 'wait_then_refresh', true],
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
      ['completed_confirmed', world({ status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', worker_version: '2026-12-18.2', deleted_counts: { posts: 1 } }), {}, 'hold_for_decision', true],
      ...[`${KEEPS}+identity-copy-unconfirmed`, '2026-12-18.5+identity-copy-unconfirmed', ...['earlier-counts-unknown', 'generated-copy-unconfirmed', 'storage-unconfirmed', 'identity-requests-unrecorded'].map(mark => `${VERSION}+${mark}`)].flatMap((worker_version): Array<[string, Record<string, Row[]>, Parameters<typeof store>[1], string, boolean]> => {
        const done = { status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', worker_version };
        return [['completed_confirmed', world(done), {}, 'check_and_close', true], ['completed_confirmed', world(done), { fail: ['account_deletion_receipt_checks'] }, 'check_and_close', true],
          ['completed_confirmed', world(done, { account_deletion_receipt_checks: [{ deletion_request_id: REQUEST }] }), {}, 'none', false]];
      }),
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
    const deleted = async (values: Row, rows: Record<string, Row[]> = fence) => (await read(world(values, rows))).receipt.deleted.posts;
    assert.deepEqual(await deleted({}), { value: 0, meaning: 'total' });
    assert.deepEqual(await deleted({ status: 'failed', retry_count: 1, worker_version: VERSION, deleted_counts: { posts: 3 } }), { value: 3, meaning: 'total' });
    assert.deepEqual(await deleted({ status: 'failed', retry_count: 2, worker_version: `${VERSION}+earlier-counts-unknown`, deleted_counts: { posts: 3 } }), { value: 3, meaning: 'at_least' });
    for (const posts of [undefined, null, -1, 1.5, '3']) assert.deepEqual(await deleted({ status: 'failed', retry_count: 1, worker_version: VERSION, deleted_counts: { posts } }), { value: null, meaning: 'unknown' });
    assert.deepEqual(await deleted({ ...claimed, worker_version: VERSION, deleted_counts: { posts: 3 } }), { value: 3, meaning: 'at_least' }, 'an attempt is still running');
    for (const status of ['failed', 'executing']) assert.deepEqual(await deleted({ status, retry_count: 1, deleted_counts: { posts: 3 } }), { value: null, meaning: 'unknown' }, 'no worker vouches for it');
    assert.deepEqual(await deleted({ status: 'failed', retry_count: 1 }, {}), { value: 0, meaning: 'total' }, 'no attempt reached an erasing step');
    assert.deepEqual(await deleted({ status: 'failed', retry_count: 1, recovery_verified: false }, {}), { value: null, meaning: 'unknown' }, 'an older worker may have erased without saying so');
    assert.deepEqual(await deleted(claimed, {}), { value: null, meaning: 'unknown' }, 'a running attempt may be about to');
  });
  it('gives every reason it has, and no other', async () => {
    const reasons = async (values: Row, rows: Record<string, Row[]> = {}) => [...(await read(world(values, rows))).reasons].sort();
    const authorized = { moderation_actions: [{ id: 'a', target_user_id: USER, action_type: 'account_permanent_deletion_authorized', created_at: '2026-12-02', metadata: { deletion_request_id: REQUEST, execution_token: TOKEN } }] };
    assert.deepEqual(await reasons({}), []);
    assert.deepEqual(await reasons(claimed, authorized), ['counts_not_recorded_yet']);
    assert.deepEqual(await reasons(claimed), ['attempt_start_unknown', 'counts_not_recorded_yet']);
    assert.deepEqual(await reasons({ status: 'failed', retry_count: 1, worker_version: VERSION }), []);
    assert.deepEqual(await reasons({ status: 'failed', retry_count: 1 }, fence), ['earlier-counts-unknown', 'outcomes_not_recorded']);
    const everyMark = { status: 'failed', retry_count: 1, worker_version: `${VERSION}+${RECEIPT_CAVEATS.join('.')}` };
    assert.deepEqual([await reasons(everyMark, fence), await reasons(everyMark)], [[...RECEIPT_CAVEATS], []], 'marks mean nothing where no attempt erased anything');
  });
  it('counts unanswered storage and vendor requests, and gives up rather than guess', async () => {
    const event = (id: string, event_type: string, path: string, media_asset_id = 'm') => ({ id, media_asset_id, event_type, details: { path } });
    const redaction = (reference: string, phase: string) => asked(reference, phase);
    const rows = { ...fence, media_assets: [{ id: 'm', owner_user_id: USER, uploader_user_id: USER, ...RECORD }, { id: 'u', owner_user_id: ADMIN, uploader_user_id: USER, ...RECORD }, { id: 'x', owner_user_id: ADMIN, uploader_user_id: ADMIN, ...RECORD }],
      media_asset_lifecycle_events: [event('1', 'purge_object_started', 'a'), event('2', 'purge_object_absent', 'a'), event('3', 'purge_object_started', 'b'), event('4', 'purge_object_started', 'a', 'u'), event('5', 'purge_object_started', 'a', 'x')],
      [JOURNAL]: [redaction('vs_1', 'dispatched'), redaction('vs_1', 'accepted'), redaction('vs_2', 'dispatched'),
        redaction('vs_3', 'dispatched'), redaction('vs_3', 'not_performed')] };
    const found = await read(world(claimed, rows));
    assert.deepEqual([found.evidence.mediaObjectsUnknown, found.evidence.identityVendor], [2, { accepted: 1, unknown: 1, notPerformed: 1 }], 'an asset they only uploaded counts, another person\'s does not');
    assert.ok(['media_outcome_unknown', 'identity_vendor_outcome_unknown'].every(reason => found.reasons.includes(reason as never)));
    const blind = await read(world(claimed, rows), { fail: ['media_asset_lifecycle_events', JOURNAL] });
    assert.deepEqual([blind.evidence.mediaObjectsUnknown, blind.evidence.identityVendor, blind.reasons.includes('evidence_unreadable')], [null, null, true]);
    const waiting = await read(world({ status: 'failed', retry_count: 1, worker_version: VERSION }, rows));
    assert.equal(waiting.nextAction, 'review_and_execute'); assert.match(waiting.decisionNeeded!, /Whether it was sent, refused or lost is unknown.*stripe did not take the request 1 of 3 times, most recently http_429\. This can be put right here, so it does not end before 2026-12-05\./);
  });
  it('asks for a decision on each unknown while it can still be looked up', async () => {
    const failed = { status: 'failed', retry_count: 1, worker_version: VERSION };
    const told = async (values: Row, rows: Record<string, Row[]> = {}, options: Parameters<typeof store>[1] = {}) => { const { nextAction, decisionNeeded } = await read(world(values, { ...fence, ...rows }), options); return [nextAction, decisionNeeded ?? '']; };
    const vendor = /identity provider/, unrecorded = /kept no record of it.*who checks with the provider before/, refused = /until it has refused often enough/, leftover = /tries the names it kept again/;
    const [next, unanswered] = await told({ ...failed, worker_version: `${VERSION}+identity-copy-unconfirmed` }, { [JOURNAL]: [asked('vs_1', 'dispatched')] });
    assert.equal(next, 'review_and_execute'); assert.doesNotMatch(unanswered!, vendor, 'the owner ruled that silence stops nothing'); assert.doesNotMatch(unanswered!, leftover);
    const emptied = { profiles: [{ id: USER, role: 'user', account_status: 'deleted' }] }, copy = { ...failed, worker_version: `${VERSION}+identity-copy-unconfirmed` };
    const [stop, only] = await told(copy, { ...emptied, [JOURNAL]: [asked('vs_1', 'dispatched')] });
    assert.equal(stop, 'review_and_execute', 'an emptied profile does not prove that every other step worked'); assert.doesNotMatch(only!, vendor);
    for (const rows of [{}, emptied]) {
      const [again, why] = await told(copy, { ...rows, [JOURNAL]: [asked('vs_1', 'dispatched'), asked('vs_1', 'not_performed')] });
      assert.equal(again, 'review_and_execute', 'the next attempt asks again'); assert.match(why!, refused);
      const [mixed, texts] = await told(copy, { ...rows, [JOURNAL]: [asked('vs_1', 'dispatched'), asked('vs_1', 'not_performed'), asked('vs_2', 'dispatched')] });
      assert.equal(mixed, 'review_and_execute', 'one of the two can still be asked for'); assert.match(texts!, refused);
    }
    const times = ['2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z'], [, over] = await told(copy, { [JOURNAL]: [...refusedAt('vs_1', 'http_404', ...times), ...refusedAt('vs_2', 'http_401', ...times)] });
    assert.match(over!, /stripe did not take the request 3 of 3 times, most recently http_404\. It is not asked again\. stripe did not take the request 3 of 3 times, most recently http_401\. This can be put right here/); assert.doesNotMatch(over!, /vs_/);
    const [, objects] = await told({ ...failed, worker_version: `${VERSION}+storage-unconfirmed` });
    assert.match(objects!, leftover); assert.doesNotMatch(objects!, vendor);
    for (const version of ['2026-12-18.2', `${VERSION}+identity-requests-unrecorded.storage-unconfirmed`]) {
      const [, both] = await told({ ...failed, worker_version: version, deleted_counts: { posts: 1 } });
      assert.match(both!, unrecorded); assert.match(both!, leftover);
      const [held, named] = await told({ ...failed, worker_version: version, deleted_counts: { posts: 1 } }, { ...emptied, [JOURNAL]: [asked('vs_1', 'dispatched')] });
      assert.equal(held, 'review_and_execute', 'a later attempt recorded what it would not ask'); assert.doesNotMatch(named!, vendor);
    }
    for (const table of ['media_asset_lifecycle_events', JOURNAL]) {
      const [wait, why] = await told(failed, { media_assets: [{ id: 'm', owner_user_id: USER, uploader_user_id: USER, ...RECORD }] }, { fail: [table] });
      assert.equal(wait, 'wait_then_refresh', `${table} unreadable is not zero`); assert.match(why!, /nothing is known either way/);
    }
    const finished = { status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', deleted_counts: { posts: 1 } };
    for (const version of ['2026-12-18.2', null]) { const [hold, why] = await told({ ...finished, worker_version: version }); assert.equal(hold, 'hold_for_decision'); assert.match(why!, /kept no record/); }
    assert.match((await told({ ...finished, worker_version: '2027-01-01.1+new-unknown.storage-unconfirmed' }))[1]!, /not confirmed removed.*Close the receipt with a reason/);
    const [look, copies] = await told({ ...finished, worker_version: `${KEEPS}+identity-copy-unconfirmed` });
    assert.equal(look, 'check_and_close'); assert.match(copies!, /reference is kept without the person/); assert.doesNotMatch(copies!, /stored files/);
    assert.match((await told({ ...finished, worker_version: '2026-12-18.5+identity-copy-unconfirmed' }))[1]!, /did not keep the reference/);
    assert.match((await told({ ...finished, worker_version: `${KEEPS}+earlier-counts-unknown` }))[1]!, /nothing to look for/);
    const [close, drafts] = await told({ ...finished, worker_version: `${KEEPS}+generated-copy-unconfirmed` });
    assert.equal(close, 'check_and_close'); assert.match(drafts!, /^The AI provider never confirmed that it deleted its copy of a draft.*only the provider can tell\. Close the receipt with a reason/); assert.doesNotMatch(drafts!, vendor);
    const checked = { account_deletion_receipt_checks: [{ deletion_request_id: REQUEST }] }, marked = world({ ...finished, worker_version: `${KEEPS}+storage-unconfirmed` });
    assert.deepEqual([(await read({ ...marked, ...checked })).evidence.closed, (await read(marked)).evidence.closed, (await read(marked, { fail: ['account_deletion_receipt_checks'] })).evidence.closed, (await read(world({ ...finished, worker_version: KEEPS }))).evidence.closed], [true, false, null, null]);
  });
  it('reads no meaning into evidence that went with the identity or was never kept', async () => {
    const gone = (await read(world(dispatched, noProfile), { identity: false })).evidence;
    assert.deepEqual([gone.erasureBegan, gone.identityVendor], [true, null], 'the cascade took the fence and the journal');
    for (const values of [{ status: 'failed', retry_count: 1, worker_version: '2026-12-18.2', deleted_counts: { posts: 2 } }, { status: 'failed', retry_count: 1 }, { status: 'failed', retry_count: 1, worker_version: `${VERSION}+identity-requests-unrecorded` }]) {
      assert.equal((await read(world(values, fence))).evidence.identityVendor, null, 'no journal is not a journal of nothing');
    }
    const old = await read(world({ status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', worker_version: '2026-12-18.2', retry_count: 1, deleted_counts: { posts: 0 } }));
    assert.deepEqual([old.reasons, old.receipt.deleted.posts, old.nextAction], [['earlier-counts-unknown', 'outcomes_not_recorded'], { value: 0, meaning: 'at_least' }, 'hold_for_decision']);
  });
  it('says whether the account can still be recovered, and only then', async () => {
    const open = async (values: Row, rows: Record<string, Row[]> = {}, options: Parameters<typeof store>[1] = {}) => (await read(world(values, rows), options)).recoveryOpen;
    assert.equal(await open({}), true);
    // Nothing erased, and closed all the same: a claim is all it takes.
    for (const values of [claimed, { status: 'failed', retry_count: 1, worker_version: VERSION }, { execution_started_at: '2026-12-02' }, { recovery_verified: false }, { status: 'cancelled' }, dispatched,
      { status: 'completed', user_id: null, failure_code: 'auth_delete_confirmed', worker_version: VERSION }]) assert.equal(await open(values), false, JSON.stringify(values));
    assert.equal(await open({}, noProfile, { identity: false }), false);
    assert.equal(await open({}, noProfile), null, 'the identity could not be read');
  });
  it('separates what refuses, what could not be read and what nobody can read', async () => {
    const buddy = { rent_buddy_profiles: [{ id: 'p', user_id: USER }] }, deny = ['rab_rescue_responses'];
    const unread = await read(world(dispatched, buddy), { deny });
    assert.deepEqual(unread.reasons, ['attempt_start_unknown', 'erasure_hold_not_permitted']);
    assert.doesNotMatch(unread.decisionNeeded!, /refuses/, 'no refusal was seen'); assert.match(unread.decisionNeeded!, /Whether it was sent is unknown.*read grant/);
    const both = await read(world(dispatched, { ...buddy, creator_attributions: [{ id: '1', beneficiary_user_id: USER }] }), { deny });
    assert.deepEqual(both.reasons, ['attempt_start_unknown', 'erasure_hold_not_permitted', 'held_ledger_records']); assert.match(both.decisionNeeded!, /refuses/);
    const { notChecked, reasons, decisionNeeded } = await read(world(), { absent: [], deny: Object.values(UNCHECKED_RECORDS) });
    assert.deepEqual([notChecked, reasons], [Object.keys(UNCHECKED_RECORDS), ['records_not_checked']]); assert.match(decisionNeeded!, /trip funding, outings or reservation links/);
  });
  it('carries no token, person, path or vendor reference', async () => {
    const report = await read(world(claimed, { ...fence, media_assets: [{ id: 'm', owner_user_id: USER, uploader_user_id: USER, ...RECORD }], moderation_actions: [
      { id: '1', target_user_id: USER, action_type: 'account_permanent_deletion_authorized', created_at: '2026-12-02T00:00:00Z', metadata: { deletion_request_id: REQUEST, execution_token: TOKEN } }], [JOURNAL]: [asked('vs_private', 'dispatched')],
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

describe('finished deletions that still need a look', () => {
  const done = (worker_version: string | null, status = 'completed') => ({ user_deletion_requests: [receipt({ status, user_id: null, worker_version })] });
  it('names every mark, and calls nothing clean that it could not read', async () => {
    const marks = (rows: Record<string, Row[]>, options: Parameters<typeof store>[1] = {}) => receiptMarks(store(rows, options).client, REQUEST);
    assert.deepEqual([await marks(done(KEEPS)), await marks(done(`${KEEPS}+earlier-counts-unknown.storage-unconfirmed`))], [[], ['earlier-counts-unknown', 'storage-unconfirmed']]);
    for (const stamp of [null, 'worker', '2026-12-18.2', `${KEEPS}+made-up`]) assert.deepEqual(await marks(done(stamp)), ['outcomes-not-recorded'], String(stamp));
    assert.deepEqual(await marks(done(`${KEEPS}+storage-unconfirmed.made-up`)), ['storage-unconfirmed', 'outcomes-not-recorded']);
    for (const unknown of [marks(done(KEEPS, 'executing')), marks({}), marks(done(KEEPS), { fail: ['user_deletion_requests'] })]) assert.equal(await unknown, null);
  });
  it('answers unavailable instead of an empty list', async () => {
    const row = { deletion_request_id: REQUEST, generation: GENERATION, completed_at: '2026-12-02', worker_version: `${KEEPS}+storage-unconfirmed`, file_count: 1, files: [{ bucket: 'post-media', path: 'a.jpg', kept_for: 'other' }] };
    const list = (data: unknown) => openReceipts(store({}, { rpc: { open_account_deletion_receipts: data } }).client, 50);
    assert.deepEqual(await list([row]), { receipts: [{ id: REQUEST, generation: GENERATION, completedAt: '2026-12-02', marks: ['storage-unconfirmed'], fileCount: 1, files: [{ bucket: 'post-media', path: 'a.jpg' }] }], more: false });
    assert.deepEqual([await list([]), await list(null), await list([{ ...row, files: null }]), await openReceipts(store({}).client, 50)], [{ receipts: [], more: false }, null, null, null]);
  });
  const kept = (count: number): Row[] => Array.from({ length: count }, (_, index) => ({ deletion_request_id: REQUEST, bucket: index % 2 ? 'avatars' : 'post-media', path: `${USER}/${String(index).padStart(5, '0')}.jpg` }));
  const named = ({ bucket, path }: Row) => `${bucket}/${path}`;
  it('shows every kept name, also those the database holds back, and says when others are waiting', async () => {
    const files = kept(1251), sorted = files.map(named).sort(), first = [...files].sort((a, b) => (named(a) < named(b) ? -1 : 1)).slice(0, 100);
    const row = { deletion_request_id: REQUEST, generation: GENERATION, completed_at: '2026-12-02', worker_version: `${KEEPS}+storage-unconfirmed`, file_count: files.length, files: first };
    const db = store({ account_deletion_files_unconfirmed: [...files, { ...files[0]!, deletion_request_id: TOKEN }] }, { rpc: { open_account_deletion_receipts: [row, row, row] } });
    const found = (await openReceipts(db.client, 2))!;
    assert.deepEqual([found.more, found.receipts.length, found.receipts[0]!.files.map(named)], [true, 2, sorted], 'each name once, in one order');
    assert.equal((await openReceipts(db.client, 3))!.more, false);
    for (const options of [{ fail: ['account_deletion_files_unconfirmed'] }, {}]) assert.equal(await openReceipts(store({}, { ...options, rpc: { open_account_deletion_receipts: [row] } }).client, 2), null, 'a list that is short of names is no list');
  });
  it('does not close over a name that was not shown', async () => {
    const calls: string[] = [], close = async (files: number, options: Parameters<typeof store>[1] = {}) => {
      const db = store({ account_deletion_files_unconfirmed: kept(151) }, { rpc: { close_account_deletion_receipt: { ok: true, alreadyClosed: false } }, ...options }).client, { rpc } = db;
      db.rpc = (name: string, args: Row) => { calls.push(name); return rpc(name, args); };
      return closeReceipt(db, REQUEST, { actorId: ADMIN, generation: GENERATION, reason: 'looked', files });
    };
    const refused = await close(100); assert.equal(refused.kind, 'refused'); assert.match(JSON.stringify(refused), /More file names are kept than were shown/);
    assert.deepEqual(await close(151, { fail: ['account_deletion_files_unconfirmed'] }), { kind: 'unavailable' }); assert.deepEqual(calls, [], 'the database was not asked to close anything');
    assert.deepEqual([await close(151), await close(152)], Array(2).fill({ kind: 'closed', alreadyClosed: false }));
  });
  it('closes with a reason, and repeats only refusals it knows', async () => {
    const close = (data: unknown) => closeReceipt(store({}, { rpc: { close_account_deletion_receipt: data } }).client, REQUEST, { actorId: ADMIN, generation: GENERATION, reason: 'looked', files: 0 });
    assert.deepEqual([await close({ ok: true, alreadyClosed: false }), await close({ ok: true, alreadyClosed: true })], [{ kind: 'closed', alreadyClosed: false }, { kind: 'closed', alreadyClosed: true }]);
    for (const error of ['admin_reconciliation_required', 'deletion_changed', 'deletion_not_finished']) assert.equal((await close({ ok: false, error })).kind, 'refused', error);
    for (const answer of [null, { ok: true }, { ok: false, error: 'toString' }, { ok: false, error: 'internal detail' }]) assert.deepEqual(await close(answer), { kind: 'unconfirmed' }, JSON.stringify(answer));
    const lost = store({}).client; assert.equal((await closeReceipt(lost, REQUEST, { actorId: ADMIN, generation: GENERATION, reason: 'looked', files: 0 })).kind, 'unconfirmed', 'it may be closed');
    lost.rpc = async () => { throw new Error('timeout'); }; assert.equal((await closeReceipt(lost, REQUEST, { actorId: ADMIN, generation: GENERATION, reason: 'looked', files: 0 })).kind, 'unconfirmed');
  });
  it('asks an administrator for a reason before anything is closed, and lists them to nobody else', async () => {
    const calls: Array<[string, Row]> = [], rows = world(claimed);
    const app = express(); app.use(express.json()); app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); }); app.use(router);
    const server = http.createServer(app); await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const works = { close_account_deletion_receipt: { ok: true, alreadyClosed: false }, open_account_deletion_receipts: [] };
    const send = async (path: string, body?: object, answers: Record<string, unknown> = works, fail: string[] = []) => {
      const db = store(rows, { rpc: answers, fail }), rpc = db.client.rpc;
      db.client.rpc = (name: string, args: Row) => { calls.push([name, args]); return rpc(name, args); }; _setTestClient(db.client, true); _setTestServiceClient(db.client);
      const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/admin/deletion-receipts${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any, cache: response.headers.get('cache-control') };
    };
    try {
      for (const body of [{ generation: GENERATION }, { generation: GENERATION, reason: '  ' }, { generation: GENERATION, reason: 'ok', files: 0 }, { reason: 'Looked in Storage', files: 0 }, { generation: GENERATION, reason: 'Looked in Storage' }, { generation: GENERATION, reason: 'Looked in Storage', files: -1 }]) assert.equal((await send(`/${REQUEST}/close`, body)).status, 400, JSON.stringify(body));
      assert.deepEqual(calls, [], 'nothing was asked of the database');
      assert.deepEqual((await send(`/${REQUEST}/close`, { generation: GENERATION, reason: ' Looked in Storage ', files: 0, id: USER })).body, { ok: true, closed: true, alreadyClosed: false, deletionRequestId: REQUEST, generation: GENERATION });
      assert.deepEqual(calls.splice(0), [['close_account_deletion_receipt', { p_actor: ADMIN, p_request: REQUEST, p_generation: GENERATION, p_reason: 'Looked in Storage' }]]);
      const listed = await send(''); assert.deepEqual([listed.status, listed.body, listed.cache], [200, { receipts: [], more: false }, 'private, no-store']); calls.length = 0;
      // What failed before anything was asked is a 503. A reply that says nothing is a 500, which the app shows as unconfirmed.
      const reviewed = { generation: GENERATION, reason: 'Looked in Storage', files: 0 };
      assert.deepEqual([(await send('', undefined, {})).status, (await send(`/${REQUEST}/close`, reviewed, works, ['account_deletion_files_unconfirmed'])).status, (await send(`/${REQUEST}/close`, reviewed, {})).status,
        (await send(`/${REQUEST}/close`, reviewed, { close_account_deletion_receipt: { ok: false, error: 'deletion_changed' } })).status], [503, 503, 500, 409]); calls.length = 0;
      rows.profiles[1]!.role = 'user';
      assert.deepEqual([(await send('')).status, (await send(`/${REQUEST}/close`, reviewed)).status, calls], [403, 403, []]);
    } finally { server.close(); }
  });
});
