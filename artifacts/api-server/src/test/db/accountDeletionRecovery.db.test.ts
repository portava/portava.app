/** An interrupted permanent deletion either converges on its original receipt or
 * stays visibly held. Nothing here reports completion from an ambiguous reply.
 * The harness stops the real executor, or loses a reply, at each irreversible
 * step. Claim contention across independent sessions and the individual SQL
 * owners are covered by accountRecovery.db.test.ts. Results and limits:
 * docs/qualification/claude-account-deletion-recovery-dec18.md. */
import { after, before, describe, it } from 'node:test'; import '../helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import { executeAccountDeletion, reconcileAccountDeletion, DELETION_WORKER_VERSION } from '../../services/accountDeletion/AccountDeletionService.js';
import { processDueDeletions } from '../../lib/accountDeletionScheduler.js';
import { interruptionHarness, nth, type Fault, type Mode, type Row } from '../helpers/accountDeletionInterruption.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON } from './pressedLayoverDb.js';

import { enableSyntheticDeletion } from "../helpers/permanentDeletionRollout.js";
describe('interrupted account deletion', { skip: PRESSED_SKIP_REASON }, () => {
  enableSyntheticDeletion();
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, h: ReturnType<typeof interruptionHarness>, admin: string;
  let bystander: string, untouched: Row;
  before(async () => {
    db = await openPressedLayoverDb();
    admin = (await db.seedUser('deletion-operator')).id;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    h = interruptionHarness(db, admin);
    bystander = (await h.account()).user; untouched = await h.content(bystander);
  });
  after(async () => {
    try { if (h) assert.deepEqual(await h.content(bystander), untouched, 'a second account is never affected'); }
    finally { await db?.close(); }
  });

  type Request = Awaited<ReturnType<ReturnType<typeof interruptionHarness>['requested']>>;
  const GONE = { account: null, auth: 0, posts: 0, assets: 0, stories: 0, drafts: 0, events: 0, bytes: [] };
  const run = async (s: Request, fault?: Fault) => {
    const w = h.worker(s.user, fault), out = await executeAccountDeletion(w.client, s.user, s.opts);
    if (fault) assert.ok(w.hit(), 'the planned fault was reached');
    return { out, calls: w.calls };
  };
  async function assertComplete(s: Request) {
    const r = await h.receiptOf(s.generation);
    assert.deepEqual([r.status, r.user_id, r.execution_subject_id, r.failure_code], ['completed', null, null, 'auth_delete_confirmed']);
    assert.deepEqual([r.deleted_counts, r.tombstoned_counts], [{ posts: 1, media_assets: 1, media_events: 2 }, { posts: 1 }]);
    assert.deepEqual(await h.content(s.user), GONE);
    assert.equal(h.authCount(s.user), 1, 'one Auth deletion');
    assert.deepEqual(await db.query(`SELECT p.content,c.body FROM posts p JOIN posts_comments c ON c.post_id=p.id WHERE p.id='${s.thread}'`),
      [{ content: 'Post removed.', body: 'Retained reply' }]);
    return r;
  }
  /** Every way back in, against a claim that no live worker holds any more. */
  async function assertHeld(s: Request, reconcile: string) {
    const before = await h.receiptOf(s.generation), world = await h.content(s.user), sent = h.authCount(s.user), removed = h.removals.length;
    assert.equal(before.status, 'executing');
    assert.equal((await processDueDeletions()).executed, 0);
    const again = await run(s);
    assert.equal(again.out.ok, false); assert.equal(again.out.steps[0]!.error, 'deletion_not_claimable');
    for (const actor of [admin, s.user]) assert.equal((await db.client.rpc('recover_deleted_account',
      { p_actor: actor, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic late cancellation' })).data.error, 'permanent_deletion_started');
    for (const [name, error] of [['request_recoverable_account_deletion', 'permanent_deletion_started'], ['reactivate_self_deactivated_account', 'profile_requires_recovery']] as const)
      assert.equal((await db.client.rpc(name, { p_user: s.user })).data.error, error);
    assert.deepEqual(await reconcileAccountDeletion(db.client, before.deletion_request_id, s.opts), { ok: false, error: reconcile });
    assert.deepEqual(await h.receiptOf(s.generation), before); assert.deepEqual(await h.content(s.user), world);
    assert.deepEqual([h.authCount(s.user), h.removals.length], [sent, removed]);
  }

  // name of the call, its occurrence, label
  const IRREVERSIBLE: Array<[string, number, string]> = [
    ['rpc/erase_media_events_for_actor', 1, 'media events'],
    ['storage.remove', 1, 'canonical media bytes'],
    ['rpc/remove_account_media_asset', 1, 'canonical media row'],
    ['storage.remove', 2, 'draft upload bytes'],
    ['DELETE composer_upload_intents', 1, 'draft upload row'],
    ['storage.remove', 3, 'post and story bytes'],
    ['rpc/erase_account_post', 1, 'first post'],
    ['rpc/erase_account_post', 2, 'second post'],
    ['rpc/erase_account_post_comments', 1, 'comments'],
    ['DELETE stories', 1, 'stories'],
    ['rpc/erase_memory_for_user', 1, 'derived memory'],
    ['PATCH profiles', 1, 'profile anonymisation'],
    ['POST user_account_states', 1, 'account state'],
  ];
  for (const mode of ['stop-before', 'stop-after'] as Mode[]) for (const [call, occurrence, label] of IRREVERSIBLE)
    it(`${mode} ${label}: the claim stays held with exactly the committed counts and no Auth deletion`, async () => {
      const s = await h.requested(), { out } = await run(s, { mode, at: nth(call, occurrence) });
      assert.equal(out.ok, false);
      const r = await h.receiptOf(s.generation), world = await h.content(s.user), d = r.deleted_counts, t = r.tombstoned_counts;
      assert.equal(world.auth, 1); assert.equal(h.authCount(s.user), 0); assert.equal(r.execution_subject_id, null);
      assert.deepEqual([d.media_events ?? 0, d.media_assets ?? 0, (d.posts ?? 0) + (t.posts ?? 0)], [2 - world.events, 1 - world.assets, 2 - world.posts]);
      await assertHeld(s, 'terminal_dispatch_unverified');
    });

  it('stop before or after the dispatch fence never sends Auth and cannot be settled while the account exists', async () => {
    for (const [mode, error] of [['stop-before', 'terminal_dispatch_unverified'], ['stop-after', 'auth_deletion_unsettled'], ['lost', 'auth_deletion_unsettled']] as const) {
      const s = await h.requested(), { out, calls } = await run(s, { mode, at: nth('rpc/prepare_account_auth_deletion') });
      assert.equal(out.ok, false); assert.equal(calls.includes('auth.deleteUser'), false);
      assert.equal(await h.authPresent(s.user), true);
      await assertHeld(s, error);
    }
  });
  it('stop before the Auth deletion stays held; once the provider shows the account gone the same receipt settles', async () => {
    const s = await h.requested(); await run(s, { mode: 'stop-before', at: nth('auth.deleteUser') });
    await assertHeld(s, 'auth_deletion_unsettled');
    await h.worker(s.user).client.auth.admin.deleteUser(s.user); // the operator's provider console
    const id = (await h.receiptOf(s.generation)).deletion_request_id;
    assert.deepEqual(await reconcileAccountDeletion(db.client, id, s.opts), { ok: true, completed: true, alreadyCompleted: false });
    assert.equal((await assertComplete(s)).deletion_request_id, id);
  });
  for (const [mode, call] of [['stop-after', 'auth.deleteUser'], ['stop-before', 'rpc/settle_account_auth_deletion'], ['refused', 'rpc/settle_account_auth_deletion'],
    ['stop-after', 'rpc/settle_account_auth_deletion'], ['stop-before', 'rpc/finish_account_deletion_attempt'], ['lost', 'rpc/settle_account_auth_deletion'],
    ['lost', 'rpc/finish_account_deletion_attempt']] as Array<[Mode, string]>)
    it(`${mode} ${call}: not reported complete, then reconciled once on the original receipt`, async () => {
      const s = await h.requested(), id = (await h.receiptOf(s.generation)).deletion_request_id, { out } = await run(s, { mode, at: nth(call) });
      assert.equal(out.ok, false); assert.equal(await h.authPresent(s.user), false);
      const settled = (await h.receiptOf(s.generation)).status === 'completed';
      assert.deepEqual(await reconcileAccountDeletion(db.client, id, s.opts), { ok: true, completed: true, alreadyCompleted: settled });
      assert.deepEqual(await reconcileAccountDeletion(db.client, id, s.opts), { ok: true, completed: true, alreadyCompleted: true });
      assert.equal((await assertComplete(s)).deletion_request_id, id);
    });
  for (const status of [404, 500, 504]) for (const removed of [true, false])
    it(`an Auth ${status} is settled only by the account's ${removed ? 'absence' : 'continued presence'}`, async () => {
      const s = await h.requested(), w = h.worker(s.user); let calls = 0;
      const client = new Proxy(w.client, { get: (t, k) => k !== 'auth' ? Reflect.get(t, k) : { admin: { deleteUser: async (id: string) => {
        calls++; if (removed) await t.auth.admin.deleteUser(id); return { data: null, error: { status, message: 'Synthetic provider reply' } };
      } } } });
      const out = await executeAccountDeletion(client, s.user, s.opts);
      assert.equal(calls, 1); assert.equal(out.ok, removed);
      if (removed) await assertComplete(s); else await assertHeld(s, 'auth_deletion_unsettled');
    });

  for (const mode of ['lost', 'refused'] as Mode[]) for (const [call, occurrence, label] of IRREVERSIBLE) {
    if (mode === 'refused' && call === 'storage.remove' && occurrence !== 2) continue; // the next two cases
    it(`${mode} ${label}: one reviewed retry at most, exact totals, one Auth deletion`, async () => {
      const s = await h.requested(), id = (await h.receiptOf(s.generation)).deletion_request_id;
      const { out } = await run(s, { mode, at: nth(call, occurrence) });
      if (!out.ok) {
        const held = await h.receiptOf(s.generation);
        assert.deepEqual([held.status, h.authCount(s.user)], ['failed', 0]);
        assert.equal((await run(s)).out.ok, true);
      }
      assert.equal((await assertComplete(s)).deletion_request_id, id);
    });
  }
  it('a refused canonical media removal is never dispatched twice; the account completes only once the object is confirmed absent', async () => {
    const s = await h.requested(), path = `post-media/${s.user}/asset.jpg`, first = await run(s, { mode: 'refused', at: nth('storage.remove') });
    assert.equal(first.out.ok, false);
    const retry = await run(s);
    assert.equal(retry.out.ok, false); assert.equal(retry.calls.includes('storage.remove'), false);
    assert.equal((await h.receiptOf(s.generation)).status, 'failed'); assert.ok(h.objects.has(path)); assert.equal(await h.authPresent(s.user), true);
    h.objects.delete(path); // the storage owner confirms the removal
    assert.equal((await run(s)).out.ok, true);
    await assertComplete(s);
  });
  for (const again of [undefined, true] as const) it(`a refused removal of post and story bytes still completes, ${again ? 'and names the bytes that may remain' : 'and the last look at their folder takes them'}`, async () => {
    // Existing recorded behavior (accountDeletionCascade: "does not abort the run
    // when Storage is unavailable"). No row names them now, but their folder shows them.
    let sent = 0; const s = await h.requested(), id = (await h.receiptOf(s.generation)).deletion_request_id, { out } = await run(s, { mode: 'refused', again, at: call => call === 'storage.remove' && ++sent >= 3 });
    assert.deepEqual([out.ok, out.steps.find(x => x.step === 'delete_storage:post-media')!.ok, sent], [true, false, again ? 4 : 3]);
    const left = again ? [`post-media/${s.user}/1700000000001.jpg`, `post-media/${s.user}/story.jpg`] : [];
    assert.deepEqual(out.warnings, ['storage objects in post-media may remain', ...(again ? ['2 file(s) in the folders of this person were not confirmed removed — those objects may remain in storage'] : [])]);
    assert.deepEqual([(await h.content(s.user)).bytes, (await db.query<Row>(`SELECT bucket||'/'||path AS name FROM account_deletion_files_unconfirmed WHERE deletion_request_id='${id}' ORDER BY 1`)).map(row => row.name)], [left, left]);
  });

  for (const mode of ['lost', 'refused'] as Mode[]) it(`${mode} claim reply: nothing is erased and the request can be reviewed again`, async () => {
    const s = await h.requested(), world = await h.content(s.user), prior = await h.receiptOf(s.generation);
    const { out, calls } = await run(s, { mode, at: nth('rpc/claim_account_permanent_deletion') });
    assert.equal(out.ok, false); assert.deepEqual(out.steps.map(x => x.step), ['authorize_permanent_deletion']);
    assert.deepEqual(await h.content(s.user), world);
    const held = await h.receiptOf(s.generation);
    assert.deepEqual([held.status, held.execution_token], [mode === 'lost' ? 'failed' : 'pending', null]);
    // Their one media record is asked for its list of files, which is a read, before the claim.
    assert.deepEqual(calls.filter(c => !c.startsWith('GET')), ['rpc/account_deletion_terminal_ready', 'rpc/account_deletion_rules_ready', 'rpc/account_deletion_checks_ready', 'rpc/account_trail_payment_open', 'rpc/account_trail_payment_needs_operator', 'rpc/media_permanent_purge_paths', 'rpc/claim_account_permanent_deletion',
      ...(mode === 'lost' ? ['rpc/finish_account_deletion_attempt'] : [])]);
    assert.equal(held.deletion_request_id, prior.deletion_request_id);
    const retry = await run(s);
    assert.equal(retry.out.ok, true); assert.deepEqual(retry.out.warnings, []);
    await assertComplete(s);
  });
  it('a lost claim reply whose release also fails leaves the claim held, never assumed free', async () => {
    const s = await h.requested(), w = h.worker(s.user, { mode: 'lost', at: nth('rpc/claim_account_permanent_deletion') });
    const client = new Proxy(w.client, { get: (t, k) => k !== 'rpc' ? Reflect.get(t, k)
      : (name: string, args: Row) => name === 'finish_account_deletion_attempt' ? { data: null, error: { message: 'Synthetic outage' } } : t.rpc(name, args) });
    const out = await executeAccountDeletion(client, s.user, s.opts);
    assert.match(out.steps[0]!.error!, /reconcile the request/);
    await assertHeld(s, 'terminal_dispatch_unverified');
  });

  for (const [label, legacy] of [['an attempt that ended before counts were recorded', `status='failed',execution_started_at=now()-interval '1 day',retry_count=1`],
    ['a legacy request of unknown integrity', 'recovery_verified=false']] as const)
    it(`${label} is reported as unknown, not as a zero or a full total`, async () => {
      const s = await h.requested();
      await db.exec(`UPDATE user_deletion_requests SET ${legacy} WHERE recovery_generation='${s.generation}'`);
      // It got as far as erasing something. Every worker that could claim a request marked that first.
      await db.exec(`INSERT INTO media_event_erasure_fences(user_id) VALUES('${s.user}')`);
      assert.deepEqual((await h.receiptOf(s.generation)).deleted_counts, {});
      // A lost claim in between must not make the earlier attempt look counted.
      await run(s, { mode: 'lost', at: nth('rpc/claim_account_permanent_deletion') });
      assert.equal((await h.receiptOf(s.generation)).worker_version, null);
      const { out } = await run(s);
      assert.equal(out.ok, true);
      // Nothing about that attempt was recorded, so neither is what it asked Storage or the identity vendor.
      assert.deepEqual(out.warnings, ['Removals made by an earlier attempt are unknown; the receipt totals cover recorded attempts only',
        'An earlier attempt may have asked the identity provider to remove its copy and kept no record of it',
        'An earlier attempt could not confirm that every stored object was removed, and no row names them any more']);
    });
  it('an attempt that ended before it erased anything leaves nothing unknown', async () => {
    const s = await h.requested();
    await db.exec(`UPDATE user_deletion_requests SET status='failed',execution_started_at=now()-interval '1 day',retry_count=1 WHERE recovery_generation='${s.generation}'`);
    assert.deepEqual((await run(s)).out.warnings, []); await assertComplete(s);
  });
  it('a recorded partial attempt is known: its retry carries no unknown-count warning', async () => {
    const s = await h.requested(); await run(s, { mode: 'refused', at: nth('rpc/erase_memory_for_user') });
    const held = await h.receiptOf(s.generation);
    assert.deepEqual([held.status, held.worker_version, held.deleted_counts], ['failed', DELETION_WORKER_VERSION, { posts: 1, media_assets: 1, media_events: 2 }]);
    assert.deepEqual((await run(s)).out.warnings, []); await assertComplete(s);
  });
  it('a null count is refused by the receipt owner instead of being added as zero', async () => {
    for (const args of [{ p_prior: null, p_delta: { posts: 1 } }, { p_prior: { posts: null }, p_delta: { posts: 1 } }])
      assert.match(String((await db.client.rpc('account_deletion_totals', args)).error?.message), /invalid deletion count/);
  });

  it('an expired lease never hands the claim to another worker', async () => {
    const s = await h.requested(); await run(s, { mode: 'stop-after', at: nth('rpc/erase_account_post') });
    assert.equal((await h.one(`SELECT execution_lease_expires_at::text AS lease FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`))!.lease, 'infinity');
    await db.exec(`UPDATE user_deletion_requests SET execution_started_at=now()-interval '2 days',execution_lease_expires_at=now()-interval '1 day' WHERE recovery_generation='${s.generation}'`);
    await assertHeld(s, 'terminal_dispatch_unverified');
  });
  for (const [call, occurrence] of [['rpc/erase_account_post', 1], ['storage.remove', 3], ['PATCH profiles', 1], ['rpc/prepare_account_auth_deletion', 1]] as const)
    it(`a worker that returns at ${call} after its claim was replaced changes nothing`, { timeout: 60_000 }, async () => {
      const s = await h.requested(), at = nth(call, occurrence);
      let arrived!: () => void, resume!: () => void; const reached = new Promise<void>(r => { arrived = r; }), go = new Promise<void>(r => { resume = r; });
      const late = h.worker(s.user, undefined, async c => { if (at(c, 0)) { arrived(); await go; } }), old = executeAccountDeletion(late.client, s.user, s.opts);
      await reached;
      const r = await h.receiptOf(s.generation);
      assert.equal((await db.client.rpc('finish_account_deletion_attempt', { p_request: r.deletion_request_id, p_token: r.execution_token, p_success: false })).data, true);
      assert.equal((await run(s)).out.ok, true);
      const final = await h.receiptOf(s.generation);
      resume(); const result = await old;
      assert.equal(result.ok, false, 'the replaced worker never claims the completion');
      assert.equal(late.calls.includes('auth.deleteUser'), false);
      assert.deepEqual(await h.receiptOf(s.generation), final); await assertComplete(s);
    });
  it('duplicate admin commands, the scheduler and a stale generation produce one execution and one receipt', async () => {
    const s = await h.requested(), stale = { ...s.opts, generation: bystander };
    const results = await Promise.all([run(s), run(s), run(s), executeAccountDeletion(h.worker(s.user).client, s.user, stale).then(out => ({ out })),
      executeAccountDeletion(h.worker(s.user).client, s.user, { ...s.opts, actorId: null }).then(out => ({ out }))]);
    assert.equal((await processDueDeletions()).executed, 0);
    assert.deepEqual(results.map(r => r.out.ok).sort(), [false, false, false, false, true]);
    await assertComplete(s);
    assert.equal(Number((await h.one(`SELECT count(*) AS n FROM moderation_actions WHERE action_type='account_permanent_deletion_reconciled' AND metadata->>'generation'='${s.generation}'`))!.n), 1);
  });
  it('a cancelled request cannot be executed by an older confirmation, and its successor is unaffected', async () => {
    const s = await h.requested(), world = await h.content(s.user);
    assert.equal((await db.client.rpc('recover_deleted_account', { p_actor: s.user, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic cancellation' })).data.ok, true);
    assert.equal((await run(s)).out.ok, false);
    const next = String((await db.client.rpc('request_recoverable_account_deletion', { p_user: s.user })).data.generation);
    assert.equal((await run(s)).out.steps[0]!.error, 'deletion_changed');
    assert.deepEqual(await h.content(s.user), world); assert.equal((await h.receiptOf(next)).status, 'pending');
  });
});
