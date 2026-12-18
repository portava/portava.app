import { PERMANENT_DELETION_TEST_OPTIONS } from './helpers/accountDeletionAuthorizationFixture.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { executeAccountDeletion } from '../services/accountDeletion/AccountDeletionService.js';
import { eraseAccountMedia, FOREIGN_MEDIA_FILE } from '../services/accountDeletion/accountMediaDeletion.js';
import { accountMediaFixture, accountId, otherId, assetId, source, translation, dubbing, type Operation, type Row } from './helpers/accountMediaDeletionFixture.js';
import { awaitLoggerTransportReady } from './helpers/loggerTransportReady.js';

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
  const retry = await execute(fixture);
  assert.equal(retry.ok, true);
  assert.equal(retry.deletionRequestId, first.deletionRequestId);
  assert.deepEqual(mediaDeltas(fixture), [['failed', 100], ['prepared', 1]]);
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
    assert.ok(outcome.warnings.some(text => /until the record is corrected/.test(text)), JSON.stringify(outcome.warnings));
    assert.deepEqual([fixture.rows.media_assets, fixture.operations.filter(operation => operation.action === 'remove'), fixture.state.authDeleted], [[foreign()], [], []]);
  });
}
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
test('a restored file goes with its own record, although its path names nobody', async () => {
  const restored = `_recovered/${assetId}/${otherId}/original.mp4`;
  const fixture = accountMediaFixture({ media_assets: [{ ...source(), storage_path: restored, thumbnail_path: null }] });
  assert.equal((await execute(fixture)).ok, true);
  assert.deepEqual(fixture.operations.filter(operation => operation.action === 'remove').flatMap(operation => operation.paths!), [restored]);
});
