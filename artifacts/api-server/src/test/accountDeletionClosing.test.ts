/**
 * What a permanent deletion does because the person can still use the app while it runs.
 *
 * WHAT IS PROVEN HERE, through the real deletion over an in-memory database
 *   the minute        nothing starts in the first minute after somebody asked, and nothing
 *                     is claimed, so the account can still be recovered
 *   the closing       before the first removal this server forgets the account, and an account
 *                     that is still active is closed first; any doubt stops it with nothing erased
 *   the second look   what came in while the deletion ran is removed before the sign-in identity
 *                     goes, by the same removals, and a failure keeps the identity
 *   the words         an administrator reads what happened and what to do
 *
 * NOT PROVEN HERE: what the database does with such rows (db/accountDeletionWriteBlock.db.test.ts).
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/accountDeletionClosing.test.ts
 */
import { PERMANENT_DELETION_TEST_OPTIONS } from './helpers/accountDeletionAuthorizationFixture.js'; import './helpers/withoutRulings.js';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { executeAccountDeletion } from '../services/accountDeletion/AccountDeletionService.js';
import { ASKED_LONG_ENOUGH_AGO_MS, REMEMBERED_ACTIVE_MS, _setClosingWaitForTest } from '../services/accountDeletion/accountClosing.js';
import { LASTING_REMOVALS } from '../services/accountDeletion/accountFiles.js';
import { erasureHoldRefusal } from '../services/accountDeletion/erasureHolds.js';
import { ACCOUNT_STATE_TTL_MS, authCacheGeneration, isAccountStateRememberedActive, rememberAccountStateActive, _resetHotPathCachesForTest } from '../lib/hotPathCache.js';
import { SIGN_IN_CHECK_LIMIT_MS } from '../lib/signInCheckLimit.js';
import { accountMediaFixture, accountId, otherId, source, type Operation, type Reply, type Row } from './helpers/accountMediaDeletionFixture.js';

type Fixture = ReturnType<typeof accountMediaFixture>;
const OUTAGE: Reply = { data: null, error: { message: 'synthetic outage' } };
const askedAgo = (ms: number) => ({ user_deletion_requests: [{ user_id: accountId, status: 'pending', requested_at: new Date(Date.now() - ms).toISOString() }] });
const execute = (fixture: Fixture) => executeAccountDeletion(fixture.client, accountId, { ...PERMANENT_DELETION_TEST_OPTIONS });
const names = (fixture: Fixture) => fixture.operations.map(({ table, action }) => `${action} ${table}`);
const claimedAt = (fixture: Fixture) => names(fixture).indexOf('rpc claim_account_permanent_deletion');
const at = (fixture: Fixture, name: string, from = 0) => { const found = names(fixture).indexOf(name, from); assert.ok(found >= 0, `${name} was not asked`); return found; };
/** Runs `then` right before the named request, once. The name may end with the columns it reads. */
const when = (fixture: Fixture, name: string, then: (operation: Operation) => Reply | undefined | void) => {
  let done = false; const before = fixture.state.before;
  fixture.state.before = operation => { const call = `${operation.action} ${operation.table}`; if (!done && [call, `${call} ${operation.columns}`].includes(name)) { done = true; const reply = then(operation); if (reply) return reply; } return before(operation); };
};

let waited: number[], restore: () => void;
beforeEach(() => { waited = []; restore = _setClosingWaitForTest(async ms => { waited.push(ms); }); _resetHotPathCachesForTest(); });
afterEach(() => restore());

describe('the first minute after somebody asked', () => {
  it('starts nothing and claims nothing, and says that a minute later it will work', async () => {
    assert.equal(ASKED_LONG_ENOUGH_AGO_MS, 60_000);
    for (const ago of [0, 1_000, 59_000, -30_000]) {
      const fixture = accountMediaFixture(askedAgo(ago)), before = structuredClone(fixture.rows), outcome = await execute(fixture);
      assert.deepEqual([outcome.ok, outcome.steps, claimedAt(fixture)], [false, [{ step: 'authorize_permanent_deletion', ok: false, error: 'asked_just_now' }], -1], `${ago}`);
      assert.deepEqual([fixture.rows.user_deletion_requests, fixture.rows.profiles, fixture.state.authDeleted], [before.user_deletion_requests, before.profiles, []], 'the request waits as it was');
      const told = erasureHoldRefusal(outcome)!;
      assert.match(told, /less than a minute ago.*can still be recovered\. Try again in a minute\. This attempt erased nothing/); assert.doesNotMatch(told, /can no longer be recovered/);
    }
  });

  it('goes on once the minute has passed, and for a row that does not say when', async () => {
    for (const request of [askedAgo(61_000), askedAgo(86_400_000), {}]) { const fixture = accountMediaFixture(request); assert.equal((await execute(fixture)).ok, true); assert.deepEqual(fixture.state.authDeleted, [accountId]); }
  });

  it('is asked after the records that hold an account, and just before the claim', async () => {
    const fixture = accountMediaFixture(askedAgo(61_000)); await execute(fixture);
    assert.equal(names(fixture)[claimedAt(fixture) - 1], 'select user_deletion_requests');
    assert.deepEqual(fixture.operations[claimedAt(fixture) - 1]!.filters, [['eq', 'user_id', accountId], ['eq', 'recovery_generation', PERMANENT_DELETION_TEST_OPTIONS.generation]]);
  });

  it('is about the request that was reviewed: a newer one is answered by the claim, as before', async () => {
    const fixture = accountMediaFixture({ user_deletion_requests: [{ ...askedAgo(0).user_deletion_requests[0]!, recovery_generation: 'dddddddd-0000-4000-8000-000000000001' }] }), outcome = await execute(fixture);
    assert.deepEqual([outcome.ok, outcome.steps[0]!.error, fixture.rows.user_deletion_requests![0]!.status], [false, 'fixture_authorization_refused', 'pending']);
  });

  it('takes no answer for no permission', async () => {
    for (const reply of [OUTAGE, { data: null, error: null }]) {
      const fixture = accountMediaFixture(askedAgo(86_400_000)); when(fixture, 'select user_deletion_requests', () => reply);
      const outcome = await execute(fixture);
      assert.deepEqual([outcome.steps[0]!.error, claimedAt(fixture)], ['erasure_hold_unreadable', -1]); assert.match(erasureHoldRefusal(outcome)!, /could not be read\. This attempt erased nothing/);
    }
  });

  it('is longer than a server can go on taking the account for active', () => {
    assert.equal(REMEMBERED_ACTIVE_MS, SIGN_IN_CHECK_LIMIT_MS + ACCOUNT_STATE_TTL_MS);
    assert.ok(ASKED_LONG_ENOUGH_AGO_MS - REMEMBERED_ACTIVE_MS >= 20_000, 'and leaves room for clocks that differ');
  });
});

describe('closing the account', () => {
  /** Everything that a deletion takes away starts with this one. */
  const FIRST_REMOVAL = 'rpc erase_media_events_for_actor';

  it('makes this server forget it before anything is removed, and writes nothing about an account that is closed', async () => {
    const fixture = accountMediaFixture(); rememberAccountStateActive(accountId, authCacheGeneration()); rememberAccountStateActive(otherId, authCacheGeneration());
    let remembered: boolean[] = [];
    when(fixture, FIRST_REMOVAL, () => { remembered = [isAccountStateRememberedActive(accountId), isAccountStateRememberedActive(otherId)]; });
    assert.equal((await execute(fixture)).ok, true);
    assert.deepEqual([remembered, waited], [[false, true], []], 'nobody else is forgotten, and nobody waits');
    const updates = fixture.operations.filter(({ table, action }) => table === 'profiles' && action === 'update');
    assert.deepEqual(updates.map(({ values }) => values!.account_status), ['deleted'], 'only the tombstone');
  });

  it('closes one that is still active, and waits until every server has noticed', async () => {
    const fixture = accountMediaFixture({ profiles: [{ id: accountId, account_status: 'active' }, { id: otherId, account_status: 'active' }] });
    let closed: unknown[] = [];
    when(fixture, FIRST_REMOVAL, () => { closed = [fixture.rows.profiles!.map(({ account_status }) => account_status), [...waited]]; });
    const outcome = await execute(fixture);
    assert.equal(outcome.ok, true, JSON.stringify(outcome.steps.filter(({ ok }) => !ok)));
    assert.deepEqual(closed, [['deactivated', 'active'], [34_000]], 'closed and waited for before the first removal, and nobody else is touched');
    assert.deepEqual(outcome.steps.slice(0, 3).map(({ step }) => step), ['check_erasure_holds', 'close_account', 'erase_account_media_events']);
  });

  it('any doubt stops the deletion, with nothing erased', async () => {
    const active = { profiles: [{ id: accountId, account_status: 'active' }] };
    const cases: Array<[string, Record<string, Row[]>, string, () => Reply]> = [
      ['the state cannot be read', {}, 'select profiles account_status', () => OUTAGE], ['the answer held no rows', {}, 'select profiles account_status', () => ({ data: null, error: null })],
      ['the change is refused', active, 'update profiles', () => OUTAGE], ['the change found nobody', active, 'update profiles', () => ({ data: [], error: null })], ['the change is not confirmed', active, 'update profiles', () => ({ data: null, error: null })],
    ];
    for (const [what, rows, call, reply] of cases) {
      const fixture = accountMediaFixture({ ...rows, messages: [{ id: 'm', sender_id: accountId }] }); when(fixture, call, reply);
      const outcome = await execute(fixture);
      assert.deepEqual(outcome.steps, [{ step: 'check_erasure_holds', ok: true }, { step: 'close_account', ok: false, error: 'account_not_closed' }], what);
      assert.deepEqual([names(fixture).filter(name => /^(delete|remove|rpc erase)/.test(name)), fixture.rows.messages!.length, fixture.rows.user_deletion_requests![0]!.status, waited], [[], 1, 'failed', []], what);
      assert.match(erasureHoldRefusal(outcome)!, /could not be closed to new posts and messages\. Start another reviewed attempt.*This attempt erased nothing.*can no longer be recovered/, what);
    }
  });
});

describe('the second look', () => {
  const LATE: Record<keyof typeof LASTING_REMOVALS, { table: string; row: Row } | null> = {
    delete_messages: { table: 'messages', row: { id: 'late', sender_id: accountId } }, delete_hidden_gems: { table: 'hidden_gems', row: { id: 'late', submitted_by: accountId } },
    delete_notifications_actor: { table: 'notifications', row: { id: 'late', user_id: otherId, actor_id: accountId } }, delete_compass_memories: { table: 'compass_memories', row: { id: 'late', user_id: accountId } },
    erase_intel_contributions: null, // one call for all its tables
  };
  const CALL: Record<string, string> = { ...Object.fromEntries(Object.entries(LATE).filter(([, late]) => late).map(([name, late]) => [name, `delete ${late!.table}`])), erase_intel_contributions: 'rpc erase_intel_for_actor' };

  it('removes what came in while the deletion ran, and nothing of anybody else', async () => {
    const theirs = Object.values(LATE).flatMap(late => (late ? [late] : [])), rows: Record<string, Row[]> = {};
    for (const { table, row } of theirs) rows[table] = [{ ...row, id: 'other', sender_id: otherId, submitted_by: otherId, actor_id: otherId, user_id: otherId }];
    const fixture = accountMediaFixture(rows);
    // By then the steps have removed what was there, and the account is marked as deleted.
    when(fixture, 'upsert user_account_states', () => { for (const { table, row } of theirs) fixture.rows[table]!.push({ ...row }); });
    const outcome = await execute(fixture);
    assert.equal(outcome.ok, true, JSON.stringify(outcome.steps.filter(({ ok }) => !ok)));
    assert.deepEqual(theirs.map(({ table }) => fixture.rows[table]!.map(({ id }) => id)), theirs.map(() => ['other']));
  });

  it('comes after the providers were settled, and only the folders of the person are read between it and the last step', async () => {
    const outcome = await execute(accountMediaFixture()), steps = outcome.steps.map(({ step }) => step), look = steps.indexOf('erase_late_records');
    assert.deepEqual(steps.slice(look - 1, look + 4), ['confirm_identity_provider_erasure', 'erase_late_records', 'erase_unnamed_files', 'prepare_auth_deletion', 'auth_delete_user']);
  });

  it('sends the very same removals as the steps do', async () => {
    const fixture = accountMediaFixture(); await execute(fixture);
    const marked = at(fixture, 'upsert user_account_states');
    assert.deepEqual(Object.keys(CALL).sort(), Object.keys(LASTING_REMOVALS).sort());
    for (const [name, call] of Object.entries(CALL)) {
      const sent = fixture.operations.map((operation, index) => ({ ...operation, index })).filter(({ table, action, filters }) => `${action} ${table}` === call && !filters.some(([, column]) => call === 'delete notifications' && column === 'user_id'));
      assert.deepEqual(sent.map(({ index }) => index > marked), [false, true, true], `${name}: once as its step, and twice more`);
      for (const again of sent.slice(1)) assert.deepEqual([again.filters, again.values], [sent[0]!.filters, sent[0]!.values], name);
    }
  });

  it('a removal that fails there keeps the identity, says which one it was, and the next attempt finishes', async () => {
    for (const [name, call] of Object.entries(CALL)) {
      const fixture = accountMediaFixture(); let marked = false, failed = false;
      when(fixture, 'upsert user_account_states', () => { marked = true; const late = LATE[name as keyof typeof LATE]; if (late) (fixture.rows[late.table] ??= []).push({ ...late.row }); });
      const before = fixture.state.before; fixture.state.before = operation => { if (marked && !failed && `${operation.action} ${operation.table}` === call) { failed = true; return OUTAGE; } return before(operation); };
      const first = await execute(fixture);
      assert.deepEqual([first.ok, first.steps.at(-1), fixture.state.authDeleted, fixture.rows.user_deletion_requests![0]!.status], [false, { step: 'erase_late_records', ok: false, error: `lasting_records_remain:${name}` }, [], 'failed'], name);
      assert.match(erasureHoldRefusal(first)!, new RegExp(`would outlast the account: ${LASTING_REMOVALS[name]}\\. Start another reviewed attempt.*already erased content`), name);
      const second = await execute(fixture); assert.deepEqual([second.ok, fixture.state.authDeleted], [true, [accountId]], name);
      const late = LATE[name as keyof typeof LATE]; if (late) assert.deepEqual(fixture.rows[late.table], [], name);
    }
  });

  it('tries every removal before it stops, and names all that failed', async () => {
    const fixture = accountMediaFixture(); let marked = false; const tried: string[] = [];
    when(fixture, 'upsert user_account_states', () => { marked = true; });
    const before = fixture.state.before; fixture.state.before = operation => { const call = `${operation.action} ${operation.table}`; if (marked && Object.values(CALL).includes(call)) { tried.push(call); return call === 'delete hidden_gems' ? undefined : OUTAGE; } return before(operation); };
    const outcome = await execute(fixture);
    assert.deepEqual(tried.sort(), Object.values(CALL).sort());
    assert.match(outcome.steps.at(-1)!.error!, /^lasting_records_remain:/); assert.deepEqual(outcome.steps.at(-1)!.error!.split(':')[1]!.split(',').sort(), Object.keys(CALL).filter(name => name !== 'delete_hidden_gems').sort());
  });

  // The database refuses to remove an identity that still has one of these, and by then its only dispatch is used up.
  it('lets go once more of what would keep the identity from going', async () => {
    const fixture = accountMediaFixture();
    when(fixture, 'upsert user_account_states', () => { fixture.rows.collections = [{ id: 'late', owner_id: accountId, is_default: false }, { id: 'others', owner_id: otherId, is_default: true }]; });
    const deletes = () => fixture.operations.filter(({ table, action }) => table === 'shared_moment_contributions' && action === 'delete').length;
    // Right after the step that releases it, a request saves something for later and makes a new default collection.
    const after = fixture.state.after; let released = 0;
    fixture.state.after = (operation, reply) => { if (operation.table === 'collections' && operation.action === 'update' && ++released === 1) fixture.rows.collections![0]!.is_default = true; return after(operation, reply); };
    assert.equal((await execute(fixture)).ok, true);
    assert.deepEqual([fixture.rows.collections!.map(({ id, is_default }) => [id, is_default]), released, deletes()], [[['late', false], ['others', true]], 3, 3]);
  });

  // Whatever runs between that look and the dispatch takes time, and a request can finish in it.
  it('looks once more right before the dispatch, and nothing that failed there is passed over', async () => {
    const theirs = Object.values(LATE).flatMap(late => (late ? [late] : [])), after = 'lasting_records_remain:delete_messages';
    /** Something is saved right after the second look, which ends with the default collection. */
    const late = () => {
      const fixture = accountMediaFixture(); let looks = 0; const reply = fixture.state.after;
      fixture.state.after = (operation, given) => { if (operation.table === 'collections' && operation.action === 'update' && ++looks === 2) for (const { table, row } of theirs) (fixture.rows[table] ??= []).push({ ...row }); return reply(operation, given); };
      return fixture;
    };
    const fixture = late(); assert.equal((await execute(fixture)).ok, true);
    assert.deepEqual(theirs.map(({ table }) => fixture.rows[table]!.length), theirs.map(() => 0));

    const stuck = late(), before = stuck.state.before; stuck.state.before = operation => (operation.table === 'messages' && operation.action === 'delete' && stuck.rows.messages?.length ? OUTAGE : before(operation));
    const outcome = await execute(stuck);
    assert.deepEqual([outcome.steps.at(-1), stuck.state.authDeleted, stuck.rows.user_deletion_requests![0]!.status], [{ step: 'prepare_auth_deletion', ok: false, error: after }, [], 'failed'], 'the one dispatch is not used up');
    assert.match(erasureHoldRefusal(outcome)!, /would outlast the account: messages\. Start another reviewed attempt.*already erased content/);
    stuck.state.before = before; assert.equal((await execute(stuck)).ok, true); assert.deepEqual(stuck.rows.messages, []);
  });

  it('a photo that arrives after its check stops the deletion before the dispatch, and the next attempt takes it', async () => {
    // The notes for the assistant are removed three times: by their step, by the second look, and right before the dispatch.
    for (const [time, stop] of [[2, 'erase_unnamed_files'], [3, 'prepare_auth_deletion']] as const) {
      const fixture = accountMediaFixture();
      let looks = 0;
      const before = fixture.state.before; fixture.state.before = operation => { if (operation.action === 'delete' && operation.table === 'compass_memories' && ++looks === time) { fixture.rows.media_assets!.push(source()); fixture.state.objects.add(`post-media/${accountId}/original.mp4`); fixture.state.objects.add(`post-media/${accountId}/thumb.jpg`); } return before(operation); };
      const first = await execute(fixture);
      assert.deepEqual([first.ok, first.steps.at(-1)!.step, fixture.state.authDeleted, names(fixture).includes('rpc prepare_account_auth_deletion')], [false, stop, [], false]);
      const second = await execute(fixture);
      assert.deepEqual([second.ok, fixture.rows.media_assets, [...fixture.state.objects], fixture.state.authDeleted], [true, [], [], [accountId]], JSON.stringify(second.steps.filter(({ ok }) => !ok)));
    }
  });
});
