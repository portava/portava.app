import { PERMANENT_DELETION_TEST_OPTIONS } from './helpers/accountDeletionAuthorizationFixture.js'; import './helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { executeAccountDeletion } from '../services/accountDeletion/AccountDeletionService.js';
import { keyInAddress, leavesItsFolder, otherNamesOf, otherReadings, purgePathOf, restoredRecordOf, type PurgePath } from '../lib/media/purgePaths.js';
import { eraseAccountMedia, FOREIGN_MEDIA_FILE, MORE_MEDIA_RECORDS, removalAccepts } from '../services/accountDeletion/accountMediaDeletion.js'; import { addUnwritten, fileTargets, namesWithin, unwrittenFiles, whoseFile } from '../services/accountDeletion/accountFiles.js';
import { erasureHoldRefusal, readErasureHolds } from '../services/accountDeletion/erasureHolds.js';
import { accountMediaFixture, accountId, otherId, assetId, receiptId, source, translation, dubbing, type Operation, type Row } from './helpers/accountMediaDeletionFixture.js';
import { awaitLoggerTransportReady } from './helpers/loggerTransportReady.js'; import { storedKey } from './helpers/storageAddress.js';

before(async () => { await awaitLoggerTransportReady(); }); // one test below mocks setTimeout (testTimerLoggerReady)

const fetchBefore = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('Synthetic test forbids network'); };
after(() => { globalThis.fetch = fetchBefore; });
const execute = (fixture: ReturnType<typeof accountMediaFixture>) => executeAccountDeletion(fixture.client, accountId, { ...PERMANENT_DELETION_TEST_OPTIONS });
const inventory = (total: number) => Array.from({ length: total }, (_, index) => ({ ...source(), id: `33333333-3333-4333-8333-${String(index).padStart(12, '0')}` }));
const isSourceDelete = (operation: Operation, id: string) => operation.table === 'media_assets' && operation.action === 'delete'
  && operation.filters.some(filter => filter[1] === 'id' && filter[2] === id);
/** Count committed fixture removals by claim, independently of which
 * replies arrived. Neither final writer can submit those counts again. */
function mediaDeltas(fixture: ReturnType<typeof accountMediaFixture>) {
  const request = fixture.rows.user_deletion_requests![0]!;
  const sent = fixture.operations.filter(operation => operation.table === 'prepare_account_auth_deletion'
    || operation.table === 'finish_account_deletion_attempt' && operation.values!.p_success === false);
  for (const operation of sent) {
    assert.equal(operation.values!.p_request, request.deletion_request_id);
    assert.equal(operation.values!.p_generation, PERMANENT_DELETION_TEST_OPTIONS.generation);
    assert.equal(operation.values!.p_actor, PERMANENT_DELETION_TEST_OPTIONS.actorId);
    assert.equal(operation.values!.p_deleted.media_assets, undefined);
    assert.equal(operation.values!.p_deleted.media_events, undefined);
    for (const write of fixture.operations.filter(op => op.table === 'remove_account_media_asset'
      && op.values?.p_token === operation.values!.p_token)) {
      assert.equal(write.values!.p_admin, operation.values!.p_actor);
      assert.equal(write.values!.p_actor, accountId);
      assert.equal(write.values!.p_generation, operation.values!.p_generation);
      assert.equal(write.values!.p_request, operation.values!.p_request);
    }
  }
  assert.equal(new Set(sent.map(operation => operation.values!.p_token)).size, sent.length, 'each attempt reports under its own token');
  return sent.map(operation => [operation.table === 'prepare_account_auth_deletion' ? 'prepared' : 'failed', fixture.removalTokens.filter(token => token === operation.values!.p_token).length]);
}

for (const owner of [accountId, otherId]) test(`canonical owner ${owner === accountId ? 'same' : 'different from uploader'} uses actual lifecycle and returned versions`, async () => {
  const fixture = accountMediaFixture({ media_assets: [source(owner)] });
  const outcome = await execute(fixture);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.deletedCounts.media_assets, 1);
  const operations = fixture.operations;
  const withdrawal = operations.findIndex(operation => operation.table === 'media_assets' && operation.values?.purge_status === 'pending');
  const cancellation = operations.findIndex(operation => operation.table === 'media_derivative_cancel_asset');
  const removal = operations.findIndex(operation => operation.action === 'remove');
  const hardDelete = operations.findIndex(operation => operation.table === 'media_assets' && operation.action === 'delete');
  assert.ok(withdrawal >= 0 && cancellation > withdrawal && removal > cancellation && hardDelete > removal);
  assert.deepEqual(operations.filter(operation => operation.action === 'remove').flatMap(operation => operation.paths!).sort(), [source(owner).storage_path, source(owner).thumbnail_path].sort());
  const deletion = operations[hardDelete]!;
  assert.ok(deletion.filters.some(filter => filter[1] === 'id' && filter[2] === assetId));
  assert.ok(deletion.filters.some(filter => filter[1] === 'version' && filter[2] === 10));
  assert.ok(deletion.filters.some(filter => filter[1] === 'owner_user_id' && filter[2] === owner));
});
for (const table of ['media_caption_translation_artifacts', 'media_dubbing_artifacts']) test(`source pending ${table} is withdrawn but never removed or hard-deleted`, async () => {
  const fixture = accountMediaFixture({ media_assets: [source(otherId)], [table]: [table.includes('translation') ? translation('dispatched', otherId) : dubbing('pending', otherId)] });
  assert.equal((await execute(fixture)).ok, false);
  assert.equal(fixture.rows.media_assets![0]!.moderation_status, 'owner_deleted');
  assert.equal(fixture.rows.media_assets![0]!.version, 7);
  assert.equal(fixture.operations.some(operation => operation.action === 'remove'), false);
  assert.equal(fixture.operations.some(operation => operation.table === 'media_assets' && operation.action === 'delete'), false);
  assert.deepEqual(fixture.state.authDeleted, []);
});
for (const phase of ['withdraw', 'complete', 'delete']) test(`${phase} zero-row response preserves the retry subject`, async () => {
  const fixture = accountMediaFixture({ media_assets: [source()] });
  fixture.state.before = operation => (phase === 'complete' ? operation.table === 'advance_media_object_purge' && operation.values?.p_phase === 'completed' : operation.table === 'media_assets' &&
    (phase === 'withdraw' ? operation.values?.purge_status === 'pending' : operation.action === 'delete'))
    ? { data: [], error: null } : undefined;
  assert.equal((await execute(fixture)).ok, false);
  assert.deepEqual(fixture.state.authDeleted, []);
  assert.equal(fixture.rows.media_assets!.length, 1);
});
test('uncertain storage leaves the source withdrawn until actual absence reconciles the existing purge', async () => {
  const fixture = accountMediaFixture({ media_assets: [source()] });
  fixture.state.before = operation => operation.action === 'remove' ? { data: null, error: new Error('Unavailable') } : undefined;
  assert.equal((await execute(fixture)).ok, false);
  assert.equal(fixture.rows.media_assets![0]!.purge_status, 'failed');
  assert.deepEqual(fixture.state.authDeleted, []);
  fixture.state.before = () => undefined;
  assert.equal((await execute(fixture)).ok, false,'a healthy response cannot authorize repeating an uncertain removal');
  const dispatched=fixture.operations.filter(operation=>operation.action==='remove').flatMap(operation=>operation.paths!);
  for(const path of dispatched)fixture.state.objects.delete(`post-media/${path}`);
  assert.equal((await execute(fixture)).ok, true);
  for(const path of dispatched)assert.equal(fixture.operations.filter(operation=>operation.action==='remove' && operation.paths!.includes(path)).length,1);
  assert.equal(fixture.rows.media_assets!.length, 0);
});
for (const field of ['owner_user_id', 'version', 'storage_path', 'uploader_user_id']) test(`withdrawal returned ${field} mismatch cannot authorize cleanup`, async () => {
  const fixture = accountMediaFixture({ media_assets: [source()] });
  fixture.state.after = (operation, reply) => {
    if (operation.table === 'media_assets' && operation.values?.purge_status === 'pending') {
      const replacement = { ...source(), version: 7, ...operation.values, [field]: field === 'version' ? 4 : 'changed' };
      return { data: Array.isArray(reply.data) ? [replacement] : replacement, error: null };
    }
    return reply;
  };
  assert.equal((await execute(fixture)).ok, false);
  assert.equal(fixture.operations.some(operation => operation.action === 'remove'), false);
});
test('missing original adaptive volume holds source and account before any remove', async () => {
  const fixture = accountMediaFixture({ media_assets: [source()], media_derivative_jobs: [{ id: assetId, asset_id: assetId, kind: 'adaptive_video' }] });
  assert.equal((await execute(fixture)).ok, false);
  assert.equal(fixture.operations.some(operation => operation.action === 'remove'), false);
  assert.equal(fixture.rows.media_assets!.length, 1);
});
test('unknown cancellation commit does not fall through to storage', async () => {
  const fixture = accountMediaFixture({ media_assets: [source()] });
  fixture.state.before = operation => operation.table === 'media_derivative_cancel_asset' ? { data: null, error: null } : undefined;
  assert.equal((await execute(fixture)).ok, false);
  assert.equal(fixture.operations.some(operation => operation.action === 'remove'), false);
});

for (const phase of ['withdraw', 'delete']) test(`unknown ${phase} reply never completes; retry follows actual committed state`, async () => {
  const fixture = accountMediaFixture({ media_assets: [source()] });
  fixture.state.after = (operation, reply) => operation.table === 'media_assets' &&
    (phase === 'withdraw' ? operation.values?.purge_status === 'pending' : operation.action === 'delete') ? { data: null, error: new Error('Unknown commit') } : reply;
  assert.equal((await execute(fixture)).ok, false);
  assert.deepEqual(fixture.state.authDeleted, []);
  assert.equal(fixture.rows.user_deletion_requests![0]!.user_id, accountId);
  fixture.state.after = (_operation, reply) => reply;
  assert.equal((await execute(fixture)).ok, true);
});
test('legacy completed source without verified receipt cannot authorize another erase', async () => {
  const fixture = accountMediaFixture({ media_assets: [{ ...source(), deleted_at: '2026-10-16T00:00:00Z', moderation_status: 'owner_deleted', purge_status: 'completed' }] });
  assert.equal((await execute(fixture)).ok, false);
  assert.equal(fixture.operations.some(operation => operation.action === 'remove'),false);
  assert.equal(fixture.rows.media_assets!.length,1);
});
test('unrelated canonical source is not selected by owner-or-uploader', async () => {
  const fixture = accountMediaFixture({ media_assets: [source(otherId, otherId)] });
  assert.equal((await execute(fixture)).ok, true);
  assert.equal(fixture.rows.media_assets!.length, 1);
  assert.equal(fixture.operations.some(operation => operation.action === 'remove'), false);
  assert.deepEqual(mediaDeltas(fixture), [['prepared', 0]]);
});
test('owner source with null uploader is supported', async () => {
  const fixture = accountMediaFixture({ media_assets: [source(accountId, null)] });
  assert.equal((await execute(fixture)).ok, true);
});
for (const field of ['id', 'owner_user_id', 'uploader_user_id', 'version', 'storage_path', 'updated_at']) test(`malformed source ${field} refuses without destroying discovery identity`, async () => {
  const fixture = accountMediaFixture({ media_assets: [{ ...source(), [field]: field === 'version' ? 0 : undefined }] });
  assert.equal((await execute(fixture)).ok, false);
  assert.equal(fixture.rows.media_assets!.length, 1);
  assert.equal(fixture.operations.some(operation => operation.action === 'remove'), false);
});
test('page cursor reaches a second source page without skipping deleted rows', async () => {
  const fixture = accountMediaFixture({ media_assets: inventory(26), feature_flags: [] });
  const verified: number[] = [];
  assert.equal(await eraseAccountMedia(fixture.client, accountId, { onVerified: count => { verified.push(count); } }), 26);
  assert.deepEqual(verified, Array.from({ length: 26 }, (_, index) => index + 1));
  assert.equal(fixture.rows.media_assets!.length, 0);
});
test('a complete pass reports its media total once', async () => {
  const fixture = accountMediaFixture({ media_assets: inventory(26), feature_flags: [] });
  const outcome = await execute(fixture);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.deletedCounts.media_assets, 26);
  assert.equal(outcome.steps.find(step => step.step === 'erase_canonical_account_media')!.count, 26);
  assert.deepEqual(mediaDeltas(fixture), [['prepared', 26]]);
});
test('bounded full inventory retains remaining sources and request for another pass', async () => {
  const fixture = accountMediaFixture({ media_assets: inventory(101), feature_flags: [] });
  const first = await execute(fixture);
  assert.equal(first.ok, false);
  assert.equal(first.deletedCounts.media_assets, 100);
  assert.equal(fixture.rows.media_assets!.length, 1);
  assert.deepEqual(fixture.state.authDeleted, []);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 100]]);
  assert.deepEqual(first.steps.find(step => !step.ok), { step: 'erase_canonical_account_media', ok: false, error: MORE_MEDIA_RECORDS });
  assert.match(erasureHoldRefusal(first)!, /nothing went wrong\. Continue: start the next attempt.*can no longer be recovered/);
  assert.ok(first.warnings.some(text => /records that are left\..*Continue: start the next attempt/.test(text)), JSON.stringify(first.warnings));
  const retry = await execute(fixture);
  assert.equal(retry.ok, true);
  assert.equal(retry.deletionRequestId, first.deletionRequestId);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 100], ['prepared', 1]]);
});
test('exactly as many records as one attempt takes is finished, and an unread rest is no reason to continue', async () => {
  const all = accountMediaFixture({ media_assets: inventory(100), feature_flags: [] }), done = await execute(all);
  assert.deepEqual([done.ok, done.deletedCounts.media_assets], [true, 100]);
  const fixture = accountMediaFixture({ media_assets: inventory(101), feature_flags: [] }); let pages = 0;
  fixture.state.before = operation => operation.table === 'media_assets' && operation.filters.some(filter => filter[0] === 'gt') && ++pages === 4
    ? { data: null, error: new Error('Rest unavailable') } : undefined;
  const outcome = await execute(fixture);
  assert.deepEqual([outcome.ok, outcome.steps.find(step => !step.ok)!.error, erasureHoldRefusal(outcome)], [false, 'Account Media cleanup unconfirmed; retry required', null]);
});
// A removal that is cut off may have happened, and is not sent again. So an attempt
// that runs short of time ends between two records.
for (const [what, slow, taken] of [['removals are slow', 'remove_account_media_asset', 5], ['the first look was slow', 'feature_flags', 1]] as const) test(`an attempt stops between two records when ${what}, and says to continue`, async () => {
  const fixture = accountMediaFixture({ media_assets: inventory(8), feature_flags: [] }); let clock = 0;
  const time = mock.method(performance, 'now', () => clock);
  try {
    fixture.state.before = operation => { if (operation.table === slow) clock += slow === 'feature_flags' ? 50_000 : 10_000; return undefined; };
    const first = await execute(fixture);
    assert.deepEqual([first.ok, first.deletedCounts.media_assets, first.steps.find(step => !step.ok)?.error], [false, taken, MORE_MEDIA_RECORDS]);
    assert.match(erasureHoldRefusal(first)!, /nothing went wrong\. Continue: start the next attempt/);
    assert.deepEqual(fixture.rows.media_assets, inventory(8).slice(taken), 'the records that are left were not touched');
    fixture.state.before = () => undefined;
    assert.equal((await execute(fixture)).ok, true);
    assert.deepEqual(mediaDeltas(fixture), [['failed', taken], ['prepared', 8 - taken]]);
  } finally { time.mock.restore(); }
});
test('an attempt cut off in the middle of a record does not claim that nothing went wrong', async () => {
  const fixture = accountMediaFixture({ media_assets: inventory(3), feature_flags: [] }), time = mock.method(performance, 'now', () => 0); let removed = 0;
  fixture.state.before = operation => (operation.table === 'advance_media_object_purge' && fixture.rows.media_assets!.length < 3 ? new Promise(() => {}) as never : undefined);
  try { await assert.rejects(eraseAccountMedia(fixture.client, accountId, { timeoutMs: 1500, onVerified: count => { removed = count; } }), /^Error: Account Media cleanup unconfirmed; retry required$/); } finally { time.mock.restore(); }
  assert.equal(removed, 1);
});
test('later page read failure does not clear identity after partial cleanup', async () => {
  const fixture = accountMediaFixture({ media_assets: inventory(26), feature_flags: [] });
  fixture.state.before = operation => operation.table === 'media_assets' && operation.filters.some(filter => filter[0] === 'gt')
    ? { data: null, error: new Error('Later page unavailable') } : undefined;
  const first = await execute(fixture);
  assert.equal(first.ok, false);
  assert.equal(first.deletedCounts.media_assets, 25);
  assert.equal(fixture.rows.media_assets!.length, 1);
  assert.deepEqual(fixture.state.authDeleted, []);
  assert.equal(fixture.rows.user_deletion_requests![0]!.status, 'failed');
  assert.deepEqual(mediaDeltas(fixture), [['failed', 25]]);
  fixture.state.before = () => undefined;
  const retry = await execute(fixture);
  assert.equal(retry.ok, true);
  assert.equal(retry.deletionRequestId, first.deletionRequestId);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 25], ['prepared', 1]]);
});
test('failure of the final empty check keeps the removals already verified', async () => {
  const fixture = accountMediaFixture({ media_assets: inventory(2), feature_flags: [] });
  fixture.state.before = operation => operation.table === 'media_assets' && operation.action === 'select' && operation.columns === 'id' && operation.filters.some(([kind]) => kind === 'or')
    ? { data: null, error: new Error('Final check unavailable') } : undefined;
  assert.equal((await execute(fixture)).ok, false);
  assert.deepEqual(fixture.state.authDeleted, []);
  fixture.state.before = () => undefined;
  assert.equal((await execute(fixture)).ok, true);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 2], ['prepared', 0]]);
});
// Only the first row is acknowledged by the worker. The transaction knows
// whether the second committed even when the transport loses the reply.
for (const { reply, remaining, retried } of [
  { reply: 'refused', remaining: 2, retried: 2 },
  { reply: 'lost', remaining: 1, retried: 1 },
  { reply: 'empty', remaining: 1, retried: 1 },
  { reply: 'mismatched', remaining: 1, retried: 1 },
]) test(`second row ${reply} reply counts only the verified first row`, async () => {
  const assets = inventory(3), fixture = accountMediaFixture({ media_assets: assets, feature_flags: [] });
  const second = assets[1]!.id;
  if (reply === 'refused') fixture.state.before = operation => isSourceDelete(operation, second) ? { data: null, error: new Error('Refused') } : undefined;
  else fixture.state.after = (operation, actual) => !isSourceDelete(operation, second) ? actual
    : reply === 'lost' ? { data: null, error: new Error('Unknown commit') }
    : reply === 'empty' ? { data: [], error: null }
    : { data: [{ ...actual.data[0], version: actual.data[0].version + 1 }], error: null };
  const first = await execute(fixture);
  assert.equal(first.ok, false);
  assert.ok(first.warnings.some(warning => warning.includes('Media cleanup unconfirmed')));
  assert.equal(first.deletedCounts.media_assets, 1);
  assert.equal(fixture.rows.media_assets!.length, remaining);
  assert.deepEqual(fixture.state.authDeleted, []);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 3 - remaining]]);
  fixture.state.before = () => undefined;
  fixture.state.after = (_operation, actual) => actual;
  assert.equal((await execute(fixture)).ok, true);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 3 - remaining], ['prepared', retried]]);
});
test('a late reply changes neither the local acknowledgement count nor durable removals', async t => {
  const assets = inventory(2), fixture = accountMediaFixture({ media_assets: assets, feature_flags: [] });
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>(resolve => { reached = resolve; });
  fixture.state.after = (operation, actual) => !isSourceDelete(operation, assets[1]!.id) ? actual
    : new Promise(resolve => { release = () => resolve(actual); reached(); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = execute(fixture);
  await held;
  t.mock.timers.tick(5000);
  const first = await pending;
  t.mock.timers.reset();
  assert.equal(first.ok, false);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 2]]);
  release();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(first.deletedCounts.media_assets, 1);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 2]]);
  assert.deepEqual(fixture.state.authDeleted, []);
});
test('cancellation fences a late removal reply from the verified count', async () => {
  const assets = inventory(3), fixture = accountMediaFixture({ media_assets: assets, feature_flags: [] });
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>(resolve => { reached = resolve; });
  fixture.state.after = (operation, actual) => !isSourceDelete(operation, assets[1]!.id) ? actual
    : new Promise(resolve => { release = () => resolve(actual); reached(); });
  const controller = new AbortController(), verified: number[] = [];
  const pending = eraseAccountMedia(fixture.client, accountId, { signal: controller.signal, onVerified: count => { verified.push(count); } });
  await held;
  controller.abort();
  await assert.rejects(pending, /Account Media cleanup unconfirmed/);
  release();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(verified, [1]);
  assert.equal(fixture.rows.media_assets!.length, 1);
});
for (const mode of ['deadline', 'abort']) test(`${mode} settles a noncooperating withdrawal and fences its late continuation`, async () => {
  const fixture = accountMediaFixture({ media_assets: [source()] });
  let release!: (reply: { data: unknown; error: unknown }) => void;
  let reached!: () => void;
  const started = new Promise<void>(resolve => { reached = resolve; });
  fixture.state.before = operation => {
    if (operation.values?.purge_status === 'pending') { reached(); return new Promise(resolve => { release = resolve; }); }
    return undefined;
  };
  const controller = new AbortController();
  const pending = eraseAccountMedia(fixture.client, accountId, { signal: controller.signal, operationTimeoutMs: 50, timeoutMs: 1000 });
  await started;
  if (mode === 'abort') controller.abort();
  await assert.rejects(pending);
  release({ data: [{ ...source(), version: 7, deleted_at: '2026-10-16T00:00:00Z', moderation_status: 'owner_deleted', processing_status: 'removed', purge_status: 'pending' }], error: null });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(fixture.operations.some(operation => operation.action === 'remove'), false);
  assert.equal(fixture.operations.some(operation => operation.table === 'media_derivative_cancel_asset'), false);
});

// A backfill can put this person's name on a row that was somebody else's. The
// row can only go after its file, so nothing may happen until it is corrected.
const base = `${otherId}/1729700000000`;
for (const [what, changes] of Object.entries<Row>({
  'the original of somebody else': { storage_path: `${base}.jpg`, thumbnail_path: null },
  'a file they sent in under another name, for another owner': { owner_user_id: otherId, storage_path: `${base}.jpg`, thumbnail_path: null },
  'a file somebody else sent in, for them as the owner': { uploader_user_id: otherId, storage_path: `${base}.jpg`, thumbnail_path: null },
  'only the thumbnail of somebody else': { thumbnail_path: `${base}.thumb.jpg` },
  'a file that names nobody': { storage_path: 'generated-visuals/event/1/hero.webp', thumbnail_path: null },
  'the restored file of another record': { storage_path: `_recovered/${otherId}/${assetId}/original.jpg`, thumbnail_path: null },
})) {
  const foreign = () => ({ ...source(), ...changes });
  test(`a media record that names ${what} stops the deletion before the claim`, async () => {
    const fixture = accountMediaFixture({ media_assets: [foreign()] }), outcome = await execute(fixture);
    assert.deepEqual([outcome.ok, outcome.steps[0]!.error], [false, 'erasure_held:foreign_media_file']);
    assert.equal(fixture.rows.user_deletion_requests![0]!.status, 'pending', 'nothing claimed the request');
    assert.deepEqual([fixture.rows.media_assets, fixture.operations.filter(operation => operation.action === 'remove')], [[foreign()], []]);
  });
  test(`a record that comes to name ${what} after that check stops it there`, async () => {
    const fixture = accountMediaFixture({ media_assets: [source()] });
    fixture.state.before = operation => {
      if (operation.table === 'media_assets' && operation.filters.some(([kind]) => kind === 'or')) Object.assign(fixture.rows.media_assets![0]!, changes);
      return undefined;
    };
    const outcome = await execute(fixture);
    assert.deepEqual([outcome.ok, outcome.steps.find(step => !step.ok)], [false, { step: 'erase_canonical_account_media', ok: false, error: FOREIGN_MEDIA_FILE }]);
    assert.ok(outcome.warnings.some(text => /until that is settled/.test(text)), JSON.stringify(outcome.warnings));
    assert.deepEqual([fixture.rows.media_assets, fixture.operations.filter(operation => operation.action === 'remove'), fixture.state.authDeleted], [[foreign()], [], []]);
  });
}
test('a name that Storage reads as the file of a record somebody else makes after that check stops it there', async () => {
  const mine = { ...source(), storage_path: `${accountId}/a%20b.mp4`, thumbnail_path: null }, theirs = { ...source(), id: receiptId, owner_user_id: otherId, uploader_user_id: otherId, storage_path: `${accountId}/a b.mp4`, thumbnail_path: null };
  const fixture = accountMediaFixture({ media_assets: [mine] });
  fixture.state.before = operation => {
    if (operation.table === 'media_assets' && operation.filters.some(([kind]) => kind === 'or') && fixture.rows.media_assets!.length === 1) fixture.rows.media_assets!.push(theirs);
    return undefined;
  };
  const outcome = await execute(fixture);
  assert.deepEqual([outcome.ok, outcome.steps.find(step => !step.ok)!.error, fixture.operations.filter(operation => operation.action === 'remove')], [false, FOREIGN_MEDIA_FILE, []]);
});
test('a record that names only a copy leads to the original', async () => {
  const own = `${accountId}/1729700000000`, removedBy = async (storage_path: string) => {
    const fixture = accountMediaFixture({ media_assets: [{ ...source(), storage_path, thumbnail_path: null }] });
    assert.equal((await execute(fixture)).ok, true);
    return [...new Set(fixture.operations.filter(operation => operation.action === 'remove').flatMap(operation => operation.paths!))].sort();
  };
  assert.deepEqual(await removedBy(`${own}.mov.poster.jpg`), ['.mov', '.mov.poster.jpg', '.feed.jpg', '.thumb.jpg'].map(ending => own + ending).sort());
  const guessed = await removedBy(`${own}.feed.jpg`);
  for (const ending of ['.jpg', '.png', '.webp', '.heic', '.mp4', '.mov', '.webm', '.thumb.jpg', '.feed.jpg']) assert.ok(guessed.includes(own + ending), ending);
});
test('a copy that the record names itself is not sent with the copies it does not name', async () => {
  const own = `${accountId}/1729700000000`, fixture = accountMediaFixture({ media_assets: [{ ...source(), storage_path: `${own}.jpg`, thumbnail_path: `${own}.thumb.jpg` }] });
  assert.equal((await execute(fixture)).ok, true);
  const sent = fixture.operations.filter(operation => operation.action === 'remove').map(operation => operation.paths!);
  assert.deepEqual([sent[0], sent.flat().sort()], [[`${own}.feed.jpg`], ['.feed.jpg', '.jpg', '.thumb.jpg'].map(ending => own + ending)]);
});
test('a restored file goes with its own record, although its path names nobody', async () => {
  const restored = `_recovered/${assetId}/${otherId}/original.mp4`;
  const fixture = accountMediaFixture({ media_assets: [{ ...source(), storage_path: restored, thumbnail_path: null }] });
  assert.equal((await execute(fixture)).ok, true);
  assert.deepEqual(fixture.operations.filter(operation => operation.action === 'remove').flatMap(operation => operation.paths!), [restored]);
});
test('which objects may go with a media record', () => {
  const asset = assetId, at = `${asset}/${receiptId}`, hash = 'a'.repeat(64), cases: Array<[path: unknown, names: PurgePath]> = [
    [`${accountId}/1.jpg`, 'person'], [`${accountId.toUpperCase()}/1.jpg`, 'person'], [`${accountId}/a/b.jpg`, 'person'], [`memories/${accountId}/1.jpg`, 'person'], [`covers/${accountId}/1.jpg`, 'person'],
    [`${otherId}/1.jpg`, 'somebody_else'], [`stories/${otherId}/1.jpg`, 'somebody_else'], [`avatars/${otherId}/1.jpg`, 'somebody_else'],
    [`_recovered/${at}/original.jpg`, 'record'], [`_recovered/${at}/objects/${hash}`, 'record'], [`_retained/${at}/original`, 'record'], [`manual-captions/${asset}/v1-${hash}.json`, 'record'],
    [`_recovered/${otherId}/${receiptId}/original.jpg`, 'somebody_else'], [`_retained/${otherId}/${receiptId}/original`, 'somebody_else'], ['_recovered', 'somebody_else'], [`_recovered/${asset}/elsewhere/original.jpg`, 'nobody'], [`_recovered/${at}/objects/short`, 'nobody'], [`_recovered/${at}/original.jpg/more`, 'nobody'],
    [`_recovered/${at}/objects/${hash}/more`, 'nobody'], [`_retained/${at}/original/more`, 'nobody'], [`_retained/${at}/copy`, 'nobody'], [`manual-captions/${asset}/v0-${hash}.json`, 'nobody'], [`manual-captions/${asset}/v1-${hash}.json/more`, 'nobody'],
    [`manual-captions/${otherId}/v1-${hash}.json`, 'somebody_else'], [`elsewhere/${at}/original.jpg`, 'nobody'], ['generated-visuals/event/1/hero.webp', 'nobody'],
    [null, 'malformed'], ['', 'malformed'], [7, 'malformed'], [`${accountId}//1.jpg`, 'malformed'], [`/${accountId}/1.jpg`, 'malformed'], [`${accountId}/1.jpg/`, 'malformed'], [`${accountId}\\1.jpg`, 'malformed'], [`${accountId}/\u00001.jpg`, 'malformed'],
    [`${accountId}/./1.jpg`, 'malformed'], [`${accountId}/../${otherId}/1.jpg`, 'malformed'], [`_recovered/${asset}/../../${otherId}/1.jpg`, 'malformed'], [`${accountId}/${'a'.repeat(2048)}`, 'malformed'], [`${accountId}/${'😀'.repeat(1005)}`, 'person'], [`${accountId}/${'😀'.repeat(1006)}`, 'malformed'],
    // Escaped the way an address reads them, and names that only contain such signs.
    ...['%2e%2e', '%2E', '.%2e', '%2E.', 'a%2f..%2fb', 'a%2F%2Fb'].map(step => [`${accountId}/${step}/${otherId}/1.jpg`, 'malformed'] as [string, PurgePath]), [`${accountId}/1.jpg%2F`, 'malformed'],
    ...['50%.jpg', '1%2ejpg', 'a%2fb.jpg', '%2e%2e%2e', '1.jpg?v=1', '1#2.jpg', '%252e%252e/1.jpg'].map(name => [`${accountId}/${name}`, 'person'] as [string, PurgePath]),
  ];
  for (const [path, names] of cases) assert.equal(purgePathOf(path, asset, accountId), names, String(path).slice(0, 120));
  for (const [path, leaves] of [['a/%2e%2E/b', true], ['a/../b', true], ['%2e/b', true], ['a%2f..', true], ['a//b', false], ['a/b..c', false], ['a/%2e%2e%2e/b', false]] as const) assert.equal(leavesItsFolder(path), leaves, path);
  for (const name of ['1.jpg', '1?v=1.jpg', '1#2.jpg', '50%.jpg', 'a b+c&d.jpg', '%2e%2e', 'ü.jpg']) {
    const asked = new URL(`https://storage.invalid/object/info/post-media/${keyInAddress(`${accountId}/${name}`)}`);
    assert.deepEqual([asked.search, asked.hash, asked.pathname.split('/').slice(4).map(decodeURIComponent).join('/')], ['', '', `${accountId}/${name}`]);
  }
  const lettered = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
  for (const path of [lettered, lettered.toUpperCase()]) for (const person of [lettered, lettered.toUpperCase()]) assert.equal(purgePathOf(`${path}/1.jpg`, asset, person), 'person', 'a uuid is the same in either case');
  for (const [path, record] of [[`_recovered/${at}/original.jpg`, asset], [`_recovered/${at}/objects/${hash}`, asset], [`_retained/${at}/original`, null], [`_recovered/${asset}/../original.jpg`, null], [`_recovered/elsewhere/${receiptId}/original.jpg`, null], [`${accountId}/1.jpg`, null]] as const) assert.equal(restoredRecordOf(path), record, path);
});
test('what Storage may call a file instead is the name an address makes of it', () => {
  const read = (name: string) => otherReadings(`${accountId}/${name}`).map(found => found.slice(accountId.length + 1)).sort();
  for (const [name, others] of [['1.jpg', []], ['ü b+c.jpg', []], ['50%.jpg', []], ['a%20b.jpg', ['a b.jpg']], ['a%2Bb.jpg', ['a+b.jpg']], ['a?v=1.jpg', ['a']], ['a#1.jpg', ['a']], ['a%3Fb.jpg', ['a?b.jpg']],
    ['1.jpg ', ['1.jpg']], ['a%20b.jpg?v=2', ['a b.jpg', 'a b.jpg?v=2', 'a%20b.jpg']], ['a%20b%.jpg?v=%20', ['a%20b%.jpg']],
    // What follows the sign never named a file. In the name itself the same sign stays in the list, and the rule for paths refuses it.
    ...['1.jpg?sig=a%0Ab', '1.jpg?r=a%5Cb', '1.jpg#%00', '1.jpg?to=%2F..%2Fx'].map(name => [name, ['1.jpg']] as [string, string[]]), ['a%0Ab.jpg', ['a\nb.jpg']]] as Array<[string, string[]]>) assert.deepEqual(read(name), others, name);
  const parts = ['a', '.jpg', ' ', '%20', '%2B', '+', '?', '#', '%', '%25', 'ü', '%C3%BC', '&', "'", '"', '%3F', '%23', '~', '|', '😀']; let seed = 7, compared = 0;
  const pick = () => parts[(seed = (seed * 1103515245 + 12345) % 2147483648) % parts.length]!;
  for (let n = 0; n < 5000; n++) {
    const path = `${accountId}/x${Array.from({ length: 1 + n % 6 }, pick).join('')}`; let stored: string;
    try { stored = storedKey(path); } catch { continue; } // Storage refuses such an address
    compared++; assert.ok([path, ...otherReadings(path)].includes(stored), JSON.stringify([path, stored]));
  }
  assert.ok(compared > 2000, String(compared));
});
test('a record is not held over what follows the name of its file', async () => {
  for (const end of ['?sig=a%0Ab', '?r=a%5Cb', '#%00']) {
    const fixture = accountMediaFixture({ media_assets: [{ ...source(), storage_path: `${accountId}/1.jpg${end}`, thumbnail_path: null }] });
    fixture.objects.clear(); fixture.objects.add(`post-media/${accountId}/1.jpg`);
    assert.deepEqual([(await execute(fixture)).ok, [...fixture.objects], fixture.rows.media_assets], [true, [], []], end);
  }
});
const renamed = `${accountId}/a b.jpg`, copied = `${accountId}/1700000000101.thumb.jpg`, places = [['media_assets', 'storage_path'], ['media_assets', 'thumbnail_path'], ['post_media', 'storage_path'], ['post_media', 'thumbnail_storage_path'], ['post_media', 'feed_storage_path']] as const;
test('who else has a name is asked in every place that can name a file, in the same bucket only', async () => {
  // The person leaving sent this record's file in for its owner.
  const file = { id: assetId, owner_user_id: otherId, storage_bucket: 'post-media' }, stranger = '66666666-6666-4666-8666-666666666666';
  const rec = (more: Row) => ({ id: receiptId, owner_user_id: stranger, uploader_user_id: null, purge_status: 'not_requested', storage_path: 'x', thumbnail_path: null, ...more }), post = (more: Row) => ({ id: receiptId, user_id: stranger, storage_path: 'x', thumbnail_storage_path: null, feed_storage_path: null, ...more });
  for (const name of [renamed, copied]) for (const [table, column] of places) {
    const told = async (more: Row) => {
      const fixture = accountMediaFixture({ [table]: [{ storage_bucket: 'post-media', ...(table === 'media_assets' ? rec : post)({ [column]: name, ...more }) }] }), found = await otherNamesOf(fixture.client, file, [name, `${name}.x`], accountId);
      assert.ok(found.free.includes(`${name}.x`)); return (['free', 'kept', 'taken'] as const).find(kind => found[kind].includes(name));
    };
    const cases: Array<[string, Row, string]> = [['somebody else', {}, 'taken'], ['another bucket', { storage_bucket: 'profile-media' }, 'free'], ...(table === 'media_assets' ? [
      ['the person, as the owner', { owner_user_id: accountId }, 'kept'], ['the person, as the one who sent it in', { uploader_user_id: accountId }, 'kept'],
      ['the person, whose file is gone already', { owner_user_id: accountId, purge_status: 'completed' }, 'free'], ['somebody else, whose file is gone already', { purge_status: 'completed' }, 'taken'],
      ['the record itself', { id: assetId }, 'free'],
    ] : [['the person', { user_id: accountId }, 'free'], ['the owner of the record', { user_id: otherId }, 'free']]) as Array<[string, Row, string]>];
    for (const [who, more, expected] of cases) assert.equal(await told(more), expected, `${table}.${column} of ${who}: ${name}`);
  }
  const many = Array.from({ length: 120 }, (_, n) => `${accountId}/${n}.jpg`), fixture = accountMediaFixture({ media_assets: [rec({ storage_bucket: 'post-media', storage_path: many[119] })], post_media: [post({ storage_bucket: 'post-media', feed_storage_path: many[49] })] });
  assert.deepEqual((await otherNamesOf(fixture.client, file, many, accountId)).taken.sort(), [many[119]!, many[49]!].sort());
});
// Asked before the claim, right after it, and by the removal itself: five questions each time.
const whoElse = (fixture: ReturnType<typeof accountMediaFixture>, fails: (call: number) => unknown) => { let calls = 0;
  fixture.state.before = operation => (operation.action === 'select' && operation.filters.length === 2 && operation.filters[0]![1] === 'storage_bucket' ? fails(++calls) as any : undefined); return fixture; };
test('a name nobody could be asked about is never taken for a free one', async () => {
  const file = { id: assetId, owner_user_id: accountId, storage_bucket: 'post-media' };
  for (const reply of [{ data: null, error: { code: '57014' } }, { data: null, error: null }]) for (let nth = 1; nth <= 5; nth++) {
    const only = (from: number) => (call: number) => (call === from + nth ? reply : undefined), mine = () => ({ ...source(), storage_path: `${accountId}/a%20b.mp4`, thumbnail_path: null });
    await assert.rejects(otherNamesOf(whoElse(accountMediaFixture(), only(0)).client, file, [renamed], accountId), /could not be read/, `question ${nth}`);
    const early = whoElse(accountMediaFixture({ media_assets: [mine()] }), only(0)), refused = await execute(early);
    assert.deepEqual([refused.ok, refused.steps[0]!.error, early.rows.user_deletion_requests![0]!.status, touched(early)], [false, 'erasure_hold_unreadable', 'pending', [[mine()], [], []]], `question ${nth}`);
    const late = whoElse(accountMediaFixture({ media_assets: [mine()] }), only(10)), stopped = await execute(late);
    assert.deepEqual([stopped.ok, stopped.steps.find(step => !step.ok)!.step, late.operations.filter(operation => operation.action === 'remove'), late.rows.media_assets!.length], [false, 'erase_canonical_account_media', [], 1], `question ${nth}`);
  }
});
test('a record whose version, size or bucket the removal refuses is not accepted', () => {
  const fine = { storage_bucket: 'post-media', size_bytes: 0, version: 1 };
  assert.deepEqual([fine, { ...fine, size_bytes: null }, { ...fine, version: 0 }, { ...fine, version: 1.5 }, { ...fine, size_bytes: -1 }, { ...fine, storage_bucket: 'Post_Media' }, null].map(removalAccepts), [true, true, false, false, false, false, false]);
});
test('what goes with a file and stands in no row', () => {
  const at = (...names: string[]) => names.map(name => `${accountId}/${name}`), of = (...names: string[]) => { const { beside, guessed } = unwrittenFiles(at(...names), accountId, 'post-media'); return [beside.sort(), guessed.sort()]; };
  assert.deepEqual(of('1700000000101.jpg'), [at('1700000000101.feed.jpg', '1700000000101.thumb.jpg'), []]);
  assert.deepEqual(of('1700000000101.jpg?v=2'), [[], at('1700000000101.feed.jpg', '1700000000101.jpg', '1700000000101.thumb.jpg')]);
  assert.deepEqual(of('1700000000101.jpg', '1700000000101.thumb.jpg?v=2'), [at('1700000000101.feed.jpg', '1700000000101.thumb.jpg'), []], 'what the upload itself put there is no guess');
  assert.ok(of('1700000000101.thumb.jpg?v=2')[1]!.includes(at('1700000000101.png')[0]!)); assert.ok(of('1700000000101.thumb.jpg')[1]!.includes(at('1700000000101.png')[0]!));
  assert.deepEqual(unwrittenFiles(at('1700000000101.jpg?v=2'), accountId, 'profile-media'), { beside: [], guessed: at('1700000000101.jpg') });
  assert.deepEqual(unwrittenFiles([`${accountId}/%252e%252e/${otherId}/1.jpg`], accountId, 'post-media'), { beside: [], guessed: [] }, 'a name that leads out of the folder is no name of theirs');
  const lettered = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
  for (const path of [lettered, lettered.toUpperCase()]) for (const person of [lettered, lettered.toUpperCase()]) {
    assert.equal(whoseFile(`stories/${path}/1.jpg`, person), 'theirs'); assert.ok(unwrittenFiles([`${path}/1700000000101.feed.jpg`], person, 'post-media').guessed.includes(`${path}/1700000000101.png`));
  }
  assert.deepEqual([whoseFile(`${otherId}/1.jpg`, accountId), whoseFile('covers/1.jpg', accountId), whoseFile(`${accountId}/../1.jpg`, accountId)], ['other', 'unclear', 'unclear']);
});
const shownAs = (storage_path: string, user_id = accountId, id = assetId) => ({ id, user_id, storage_bucket: 'post-media', storage_path }), upload = `${accountId}/1700000000101`;
const gone = (fixture: ReturnType<typeof accountMediaFixture>) => [...new Set(fixture.operations.filter(operation => operation.action === 'remove').flatMap(operation => operation.paths!))].sort();
test('an account with very many files is worked through as well', async () => {
  const targets = fileTargets(), count = 150_000; for (let n = 0; n < count; n++) targets.push({ bucket: 'post-media', path: `${accountId}/${1_700_000_000_000 + n}.jpg` });
  assert.deepEqual([await addUnwritten(accountMediaFixture().client, accountId, targets), targets.length, new Set(targets.map(({ path }) => path)).size, targets.unclear], [[], 3 * count, 3 * count, []]);
});
const keptNames = (fixture: ReturnType<typeof accountMediaFixture>) => [...new Set((fixture.rows.account_deletion_files_unconfirmed ?? []).map(({ bucket, path }) => `${bucket}/${path}`))].sort();
/** It stopped before any row that names a file went, and it left no lasting mark. */
function assertStoppedNamed(fixture: ReturnType<typeof accountMediaFixture>, outcome: Awaited<ReturnType<typeof execute>>, subject: string) {
  assert.deepEqual([outcome.ok, outcome.steps.find(step => step.step === 'confirm_file_names')], [false, { step: 'confirm_file_names', ok: false, error: `file_names_unread:${subject}` }]);
  assert.match(erasureHoldRefusal(outcome)!, new RegExp(`could be read: ${subject}\\.`));
  const request = fixture.rows.user_deletion_requests![0]!; assert.deepEqual([request.status, fixture.state.authDeleted], ['failed', []]); assert.doesNotMatch(String(request.worker_version), /\+/);
  assert.deepEqual(fixture.operations.filter(({ table, action }) => action === 'delete' && !['media_assets', 'shared_moment_contributions'].includes(table)).map(({ table }) => table), [], 'no row went');
}
test('a file that only a post names goes under every name, with its copies', async () => {
  const fixture = accountMediaFixture({ post_media: [shownAs(`${upload}.jpg?v=2`)] }), outcome = await execute(fixture);
  assert.deepEqual([outcome.ok, outcome.warnings, gone(fixture)], [true, [], [`${upload}.feed.jpg`, `${upload}.jpg`, `${upload}.jpg?v=2`, `${upload}.thumb.jpg`]]);
  // A record of their own does not keep it here: what is still to go, goes.
  const own = accountMediaFixture({ post_media: [shownAs(`${upload}.jpg?v=2`)] }); own.state.before = operation => (operation.columns?.startsWith('id, owner_user_id, uploader_user_id, storage_path') ? { data: [{ id: receiptId, owner_user_id: accountId, uploader_user_id: null, storage_path: `${upload}.jpg`, thumbnail_path: null, purge_status: 'not_requested' }], error: null } : undefined);
  await execute(own); assert.ok(gone(own).includes(`${upload}.jpg`));
});
test('a file that a post of theirs names only in a roundabout way is kept when somebody else names it, and the receipt says so', async () => {
  const record = (storage_path: string) => ({ ...source(otherId, otherId), storage_path, thumbnail_path: null }), all = [`${upload}.feed.jpg`, `${upload}.jpg`, `${upload}.jpg?v=2`, `${upload}.thumb.jpg`];
  for (const [what, rows, kept] of [
    ['a record', { media_assets: [record(`${upload}.jpg`)] }, `${upload}.jpg`], ['a record of a copy', { media_assets: [record(`${upload}.thumb.jpg`)] }, `${upload}.thumb.jpg`], ['a post', { shown: `${upload}.feed.jpg` }, `${upload}.feed.jpg`],
  ] as Array<[string, { media_assets?: Row[]; shown?: string }, string]>) {
    const { shown, media_assets = [] } = rows, fixture = accountMediaFixture({ media_assets, post_media: [shownAs(`${upload}.jpg?v=2`), ...(shown ? [shownAs(shown, otherId, receiptId)] : [])] }), outcome = await execute(fixture);
    assert.deepEqual([outcome.ok, outcome.steps.find(step => !step.ok)], [true, { step: 'collect_renamed_paths', ok: false, error: '1 of them belong to a row of somebody else' }], what);
    assert.deepEqual([gone(fixture), ...[/under another name/, /^1 file\(s\) in the folders of this person were kept, because a media record or a post of somebody else has them/].map(said => outcome.warnings.filter(text => said.test(text)).length)], [all.filter(path => path !== kept), 1, media_assets.length], what); // the folder is told only where the file is stored
    assert.match(String(fixture.rows.user_deletion_requests![0]!.worker_version), /\+storage-unconfirmed$/); assert.deepEqual(keptNames(fixture), [`post-media/${kept}`], 'an administrator can look for it');
  }
  for (const reply of [{ data: null, error: new Error('synthetic outage') }, { data: null, error: null }]) for (let nth = 1; nth <= 5; nth++) {
    const fixture = whoElse(accountMediaFixture({ post_media: [shownAs(`${upload}.jpg?v=2`), shownAs(`${upload}.mov`, accountId, receiptId)] }), call => (call === nth ? reply : undefined)), outcome = await execute(fixture);
    assert.deepEqual([outcome.ok, outcome.steps.find(step => !step.ok)], [false, { step: 'collect_renamed_paths', ok: false, error: 'who else names them could not be read' }]);
    assert.deepEqual(gone(fixture), [`${upload}.feed.jpg`, `${upload}.jpg?v=2`, `${upload}.mov`, `${upload}.mov.poster.jpg`, `${upload}.thumb.jpg`], 'only what their own rows give, and what the upload put beside it');
    assertStoppedNamed(fixture, outcome, 'files under another name'); assert.equal((await execute(fixture)).ok, true);
    assert.ok(gone(fixture).includes(`${upload}.jpg`), 'the rows were still there, so the next attempt finds it'); assert.doesNotMatch(String(fixture.rows.user_deletion_requests![0]!.worker_version), /\+/);
  }
});
test('a post whose file Storage would read as a step out of the folder marks the receipt, and takes nothing there', async () => {
  const given = `${accountId}/%252e%252e/${otherId}/1.jpg`, fixture = accountMediaFixture({ post_media: [shownAs(given)] }), outcome = await execute(fixture);
  assert.deepEqual([outcome.ok, gone(fixture), outcome.steps.find(step => !step.ok)!.step], [true, [given], 'collect_unclear_paths']);
  assert.deepEqual(keptNames(fixture), [`post-media/${accountId}/%2e%2e/${otherId}/1.jpg`]);
});
// Everything of theirs that can name a file, and every read of it. Which reads there are is
// learned from a run in which none fails, so a new list of files is tried here as well.
const everyList = () => { const by = { user_id: accountId, author_id: accountId, owner_id: accountId, sender_id: accountId, submitted_by: accountId, reviewer_id: accountId, uploader_id: accountId, host_id: accountId, appellant_id: accountId, actor_user_id: accountId, actor_id: accountId, id: assetId };
  const file = (n: number) => `post-media/${accountId}/170000000020${n}.jpg`;
  return accountMediaFixture({ profiles: [{ id: accountId, account_status: 'deactivated', avatar_url: `profile-media/avatars/${accountId}/9.jpg` }], post_media: [shownAs(`${upload}.jpg?v=2`), { ...shownAs(`_recovered/${otherId}/${receiptId}/original.jpg`), id: receiptId }], posts: [{ ...by, media_urls: [file(0)] }], stories: [{ ...by, media_url: file(1) }], messages: [{ ...by, media_url: file(2), msg_type: 'gif', body: file(3) }],
    hidden_gems: [{ ...by, image_url: file(4) }], reviews: [{ ...by, photos: [file(5)] }], highlights: [{ ...by, media_url: file(6) }], collections: [{ ...by, cover_url: file(7) }], appeals: [{ ...by, evidence_url: file(8) }] }); };
const named = (fixture: ReturnType<typeof accountMediaFixture>) => Object.fromEntries(['post_media', 'posts', 'stories', 'messages', 'hidden_gems', 'reviews', 'highlights', 'collections', 'appeals'].map(table => [table, structuredClone(fixture.rows[table])]));
test('whichever read fails before the rows go, no row that names a file goes, and the next attempt finishes with every file', async () => {
  const clean = everyList(), done = await execute(clean), files = gone(clean); assert.deepEqual([done.ok, done.warnings], [true, []], JSON.stringify(done.steps.filter(step => !step.ok)));
  assert.ok(Array.from({ length: 9 }, (_, n) => `${accountId}/170000000020${n}.jpg`).every(path => files.includes(path)) && files.includes(`avatars/${accountId}/9.jpg`), files.join(' '));
  const from = clean.operations.findIndex(({ table }) => table === 'claim_account_permanent_deletion'), to = clean.operations.findIndex(({ action }) => action === 'remove'), reads = clean.operations.slice(from, to).filter(({ action }) => action === 'select').length;
  assert.ok(reads > 25, `${reads} reads`); const stops = new Set<string>();
  for (const reply of [{ data: null, error: new Error('synthetic outage') }, { data: null, error: null }]) for (let nth = 1; nth <= reads; nth++) {
    const fixture = everyList(), before = named(fixture); let claimed = false, seen = 0, failed = '';
    fixture.state.before = operation => { claimed ||= operation.table === 'claim_account_permanent_deletion'; if (!claimed || operation.action !== 'select' || ++seen !== nth) return undefined; failed = `${operation.table}: ${operation.columns}`; return reply; };
    const outcome = await execute(fixture), told = `read ${nth}, ${failed}, ${reply.error ? 'an error' : 'no answer'}`;
    // It may go on only where the read had nothing to do with a file.
    if (outcome.ok) { assert.deepEqual([gone(fixture), keptNames(fixture)], [files, []], `${told}: went on without a file`); continue; }
    stops.add(outcome.steps.at(-1)!.step); assert.deepEqual([named(fixture), fixture.state.authDeleted, fixture.rows.user_deletion_requests![0]!.status], [before, [], 'failed'], told);
    assert.doesNotMatch(String(fixture.rows.user_deletion_requests![0]!.worker_version), /storage-unconfirmed/, told);
    fixture.state.before = () => undefined; assert.equal((await execute(fixture)).ok, true, told); assert.deepEqual([gone(fixture), keptNames(fixture)], [files, []], told);
  }
  assert.ok(stops.has('confirm_file_names'), [...stops].join());
});
test('a file whose name cannot be kept stops the deletion, and the next attempt keeps it', async () => {
  const theirs = () => accountMediaFixture({ media_assets: [{ ...source(otherId, otherId), storage_path: `${upload}.jpg`, thumbnail_path: null }], post_media: [shownAs(`${upload}.jpg?v=2`)] }), row = [shownAs(`${upload}.jpg?v=2`)];
  for (const how of ['refused', 'lost']) {
    const fixture = theirs(), broken = { data: null, error: new Error('synthetic outage') };
    if (how === 'refused') fixture.state.before = operation => (operation.table === 'account_deletion_files_unconfirmed' && operation.action === 'upsert' ? broken : undefined);
    else fixture.state.after = (operation, reply) => (operation.table === 'account_deletion_files_unconfirmed' && operation.action === 'upsert' ? broken : reply);
    const outcome = await execute(fixture); assert.deepEqual([outcome.ok, outcome.steps.at(-1)!.step, outcome.steps.at(-1)!.ok], [false, 'record_storage_outcome', false], how);
    assert.match(erasureHoldRefusal(outcome)!, /rows that name those files were kept/); assert.deepEqual([fixture.rows.post_media, fixture.state.authDeleted, fixture.rows.user_deletion_requests![0]!.status], [row, [], 'failed']);
    assert.doesNotMatch(String(fixture.rows.user_deletion_requests![0]!.worker_version), /\+/, 'the rows still name it');
    fixture.state.before = () => undefined; fixture.state.after = (_, reply) => reply; assert.equal((await execute(fixture)).ok, true);
    assert.deepEqual([keptNames(fixture), fixture.state.authDeleted], [[`post-media/${upload}.jpg`], [accountId]]); assert.match(String(fixture.rows.user_deletion_requests![0]!.worker_version), /\+storage-unconfirmed$/);
  }
});
test('a removal that never got an answer keeps the name of each file, and without a receipt it stops', async () => {
  const outage = () => { throw new Error('synthetic outage'); }, silent = () => { const fixture = accountMediaFixture({ post_media: [shownAs(`${upload}.jpg`)] }), { from } = fixture.client.storage; fixture.client.storage.from = bucket => Object.assign(from(bucket), { remove: outage, info: outage }); return { fixture, mend: () => { fixture.client.storage.from = from; } }; };
  const all = [`post-media/${upload}.feed.jpg`, `post-media/${upload}.jpg`, `post-media/${upload}.thumb.jpg`], { fixture } = silent(); assert.equal((await execute(fixture)).ok, true); assert.deepEqual(keptNames(fixture), all);
  const bare = silent(), only = () => executeAccountDeletion(bare.fixture.client, accountId, { ...PERMANENT_DELETION_TEST_OPTIONS, contentOnly: true }), outcome = await only();
  assert.deepEqual([outcome.ok, outcome.steps.at(-1), bare.fixture.rows.post_media], [false, { step: 'confirm_file_names', ok: false, error: '3 file(s) may be left, and there is no receipt to keep their names' }, [shownAs(`${upload}.jpg`)]]);
  bare.mend(); assert.equal((await only()).ok, true); assert.deepEqual(gone(bare.fixture), all.map(name => name.replace('post-media/', '')));
});
test('a value that leads to no file is kept by its name alone, without a token and without the text around it', () => {
  const file = `${accountId}/1.jpg`, kept = (value: string) => namesWithin(value, accountId).map(({ bucket, path }) => `${bucket} ${path}`);
  for (const [value, names] of [
    [`https://old.example/storage/v1/object/sign/post-media/${accountId}%2F1.jpg?token=SECRET#x`, [`post-media https://old.example/storage/v1/object/sign/post-media/${accountId}%2F1.jpg`]],
    [`/api/media/file?path=post-media/${file}&token=SECRET&w=2`, [`post-media /api/media/file?path=post-media/${file}`]], [`//old.example/storage/v1/${file}?t=SECRET`, [`unknown //old.example/storage/v1/${file}`]],
    [`PRIVATE WORDS (post-media/${file}) and "profile-media/${accountId}/2.jpg" MORE`, [`post-media post-media/${file}`, `profile-media profile-media/${accountId}/2.jpg`]],
    [`PRIVATE post-media WORDS ${accountId} MORE`, [`unknown ${accountId}`]], [`${accountId}/a b.jpg`, [`unknown ${accountId}/a b.jpg`]], [`post-media/${accountId.toUpperCase()}%2Fa b.jpg?v=2`, [`post-media post-media/${accountId.toUpperCase()}%2Fa b.jpg?v=2`]],
  ] as const) assert.deepEqual(kept(value), names, value);
});
// The list is asked for twice: before the claim, and again before the record changes.
const listing = (answer: (call: number) => { data: unknown; error: unknown } | undefined, media = [source()]) => {
  const fixture = accountMediaFixture({ media_assets: media }); let calls = 0;
  fixture.state.before = operation => (operation.table === 'media_permanent_purge_paths' ? answer(++calls) : undefined);
  return { fixture, calls: () => calls };
};
const own = [source().storage_path, source().thumbnail_path], touched = (fixture: ReturnType<typeof accountMediaFixture>) => [fixture.rows.media_assets, fixture.operations.filter(operation => operation.action === 'remove'), fixture.state.authDeleted];
for (const [what, error, refusal] of [
  ['cannot be read', { code: '57014' }, 'erasure_hold_unreadable'], ['gives no answer', null, 'erasure_hold_unreadable'], ['may not be read', { code: '42501' }, 'erasure_hold_not_permitted'],
] as const) test(`a file list that ${what} stops the deletion before the claim`, async () => {
  const { fixture } = listing(() => ({ data: null, error })), outcome = await execute(fixture);
  assert.deepEqual([outcome.ok, outcome.steps[0]!.error, fixture.rows.user_deletion_requests![0]!.status], [false, refusal, 'pending']);
  assert.deepEqual(touched(fixture), [[source()], [], []]);
});
for (const code of ['PGRST202', '42883']) test(`a database without the file list (${code}) is still asked about the record's own paths`, async () => {
  const missing = () => ({ data: null, error: { code } }), read = async (media: Row) => readErasureHolds(listing(missing, [media as ReturnType<typeof source>]).fixture.client, accountId);
  assert.deepEqual(await read(source()), { holds: [], unread: null });
  assert.deepEqual(await read({ ...source(), thumbnail_path: `${otherId}/1.thumb.jpg` }), { holds: ['foreign_media_file'], unread: null });
});
test('a file list that changes after the claim stops the removal before the record changes', async () => {
  const before = new Map<string, (string | null)[]>([['a file of somebody else', [...own, `${otherId}/1.feed.jpg`]], ['an empty entry', [...own, null]]]);
  for (const [what, paths] of before) {
    // Asked before the claim, right after it, and by the removal itself.
    const { fixture, calls } = listing(call => (call > 2 ? { data: paths, error: null } : undefined)), outcome = await execute(fixture);
    assert.deepEqual([calls(), outcome.steps.find(step => !step.ok)], [3, { step: 'erase_canonical_account_media', ok: false, error: FOREIGN_MEDIA_FILE }], what);
    assert.deepEqual(touched(fixture), [[source()], [], []], what);
  }
  for (const answer of [{ data: null, error: { code: '57014' } }, { data: [], error: null }]) {
    const { fixture } = listing(call => (call > 2 ? answer : undefined)), outcome = await execute(fixture);
    assert.deepEqual(outcome.steps.find(step => !step.ok), { step: 'erase_canonical_account_media', ok: false, error: 'Account Media cleanup unconfirmed; retry required' });
    assert.deepEqual(touched(fixture), [[source()], [], []]);
  }
});
test('every media record is asked about once, also when there are many', async () => {
  const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`, media = Array.from({ length: 45 }, (_, n) => ({ ...source(), id: id(n), storage_path: `${accountId}/${n}.mp4`, thumbnail_path: null }));
  media.push({ ...source(otherId, accountId), id: id(45), storage_path: `${accountId}/45.mp4`, thumbnail_path: null } as typeof media[number]);
  const asked: unknown[] = [], { fixture } = listing(() => undefined, media as ReturnType<typeof source>[]); const { before } = fixture.state;
  fixture.state.before = operation => { if (operation.table === 'media_permanent_purge_paths') asked.push(operation.values!.p_asset); return before(operation); };
  assert.deepEqual(await readErasureHolds(fixture.client, accountId), { holds: [], unread: null });
  assert.deepEqual(asked.sort(), media.map(asset => asset.id));
});
test('a restored file whose record belongs to another account is kept, and so is the record', async () => {
  const path = `_recovered/${assetId}/${receiptId}/original.jpg`, theirs = { ...source(otherId, otherId), storage_path: path, thumbnail_path: null };
  const fixture = accountMediaFixture({ media_assets: [theirs], post_media: [{ id: assetId, user_id: accountId, storage_bucket: 'post-media', storage_path: path }, { id: receiptId, user_id: accountId, storage_bucket: 'post-media', storage_path: path }] }), outcome = await execute(fixture);
  assert.ok(outcome.warnings.includes('1 restored file(s) named by their posts belong to the media record of another account and were kept — those objects may remain in storage'), JSON.stringify(outcome.warnings));
  assert.deepEqual([outcome.ok, fixture.rows.media_assets, fixture.operations.filter(operation => operation.action === 'remove')], [true, [theirs], []]);
  assert.match(String(fixture.rows.user_deletion_requests![0]!.worker_version), /\+storage-unconfirmed$/); assert.deepEqual(keptNames(fixture), [`post-media/${path}`]);
});
test('every restored file is looked up, also when there are many', async () => {
  const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`, path = (n: number) => `_recovered/${id(n)}/${receiptId}/original.jpg`;
  const fixture = accountMediaFixture({ media_assets: [{ ...source(otherId, otherId), id: id(100), storage_path: path(100), thumbnail_path: null }],
    post_media: Array.from({ length: 101 }, (_, n) => ({ id: id(n), user_id: accountId, storage_bucket: 'post-media', storage_path: path(n) })) }), outcome = await execute(fixture);
  assert.ok(outcome.warnings.some(text => text.startsWith('1 restored file(s) named by their posts')), JSON.stringify(outcome.warnings));
});
test('a restored file whose record cannot be looked up marks the outcome', async () => {
  const path = `_recovered/${otherId}/${receiptId}/original.jpg`;
  for (const reply of [{ data: null, error: new Error('synthetic outage') }, { data: null, error: null }]) {
    const fixture = accountMediaFixture({ post_media: [{ id: assetId, user_id: accountId, storage_bucket: 'post-media', storage_path: path }] });
    fixture.state.before = operation => (operation.table === 'media_assets' && operation.columns === 'id' && operation.filters.some(([kind]) => kind === 'in') ? reply : undefined);
    const outcome = await execute(fixture);
    assert.equal(outcome.steps.find(step => step.step === 'check_restored_files')!.ok, false); assertStoppedNamed(fixture, outcome, 'restored files');
    assert.ok(outcome.warnings.includes('Whose restored files some posts name could not be read — those objects may remain in storage'), JSON.stringify(outcome.warnings));
    fixture.state.before = () => undefined; assert.equal((await execute(fixture)).ok, true); assert.doesNotMatch(String(fixture.rows.user_deletion_requests![0]!.worker_version), /\+/);
  }
});
