/** Evidence for migration 4455, which was the proposal of this folder. Not part of the API
 * suite. Runs the real executor against a disposable local database: stop it
 * before and after every write it makes, release the interrupted claim, retry
 * once, and require the original receipt with exact totals. README.md has the command. */
import { after, before, describe, it } from 'node:test'; import '../../../artifacts/api-server/src/test/helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { executeAccountDeletion, reconcileAccountDeletion } from '../../../artifacts/api-server/src/services/accountDeletion/AccountDeletionService.js';
import { interruptionHarness, nth, type Mode, type Row } from '../../../artifacts/api-server/src/test/helpers/accountDeletionInterruption.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON } from '../../../artifacts/api-server/src/test/db/pressedLayoverDb.js';
import { migration, rollback } from '../../../artifacts/api-server/src/test/db/proposalFixtures.js';
import { enableSyntheticDeletion } from '../../../artifacts/api-server/src/test/helpers/permanentDeletionRollout.js';
const sql = (name: 'up.sql' | 'down.sql') => name === 'up.sql' ? migration(4455) : rollback(4455);

describe('release of an interrupted deletion', { skip: PRESSED_SKIP_REASON }, () => {
  enableSyntheticDeletion();
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, h: ReturnType<typeof interruptionHarness>, admin: string, bystander: string, untouched: Row;
  before(async () => {
    db = await openPressedLayoverDb(); admin = (await db.seedUser('release-operator')).id;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    h = interruptionHarness(db, admin); bystander = (await h.account()).user; untouched = await h.content(bystander);
    await db.exec(sql('down.sql')); // A migrated database has 4455. The first case needs one from before it.
  });
  after(async () => { await db?.close(); });
  const release = async (s: { generation: string }, patch: Row = {}) => (await db.client.rpc('release_interrupted_account_deletion', {
    p_actor: admin, p_request: (await h.receiptOf(s.generation)).deletion_request_id, p_generation: s.generation, p_reason: 'Worker confirmed stopped', ...patch })).data;
  const age = (user: string) => db.exec(`UPDATE moderation_actions SET created_at=created_at-interval '16 minutes' WHERE target_user_id='${user}' AND action_type='account_permanent_deletion_authorized'`);

  it('up marks only receipts whose counts were never recorded; down refuses to lose the marker; both replay', async () => {
    const [known, legacy, failed] = [await h.requested(), await h.requested(), await h.requested()];
    await db.exec(`UPDATE user_deletion_requests SET recovery_verified=false WHERE recovery_generation='${legacy.generation}';
      UPDATE user_deletion_requests SET status='failed',retry_count=1,execution_started_at=now() WHERE recovery_generation='${failed.generation}'`);
    await db.exec(sql('up.sql'));
    const marks = async () => Promise.all([known, legacy, failed].map(async s => (await h.one(`SELECT earlier_counts_unknown AS u FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`))!.u));
    assert.deepEqual(await marks(), [false, true, true]);
    assert.equal((await executeAccountDeletion(h.worker(failed.user).client, failed.user, failed.opts)).ok, true);
    assert.deepEqual(await marks(), [false, true, true], 'the marker survives completion');
    await assert.rejects(db.exec(sql('down.sql')), /unknown earlier counts exist/); await db.exec('ROLLBACK');
    await db.exec(`UPDATE user_deletion_requests SET earlier_counts_unknown=false`);
    await db.exec(sql('down.sql')); await db.exec(sql('up.sql'));
  });
  it('authority, generation, age and dispatch all bound the release; it is idempotent and audited once', async () => {
    const s = await h.requested(), w = h.worker(s.user, { mode: 'stop-after', at: nth('rpc/erase_account_post') });
    await executeAccountDeletion(w.client, s.user, s.opts);
    assert.equal((await release(s)).error, 'deletion_still_running'); await age(s.user);
    assert.equal((await release(s, { p_actor: s.user })).error, 'admin_reconciliation_required');
    assert.equal((await release(s, { p_reason: ' ' })).error, 'admin_reconciliation_required');
    assert.equal((await release(s, { p_generation: randomUUID() })).error, 'deletion_changed');
    assert.deepEqual(await release(s), { ok: true, alreadyReleased: false }); assert.deepEqual(await release(s), { ok: true, alreadyReleased: true });
    assert.equal((await h.one(`SELECT count(*)::int AS n FROM moderation_actions WHERE target_user_id='${s.user}' AND action_type='account_permanent_deletion_interrupted'`))!.n, 1);
    const d = await h.requested(); await executeAccountDeletion(h.worker(d.user, { mode: 'stop-before', at: nth('auth.deleteUser') }).client, d.user, d.opts); await age(d.user);
    assert.equal((await release(d)).error, 'deletion_not_releasable');
    const p = await h.requested(); assert.equal((await release(p)).error, 'deletion_not_releasable');
    for (const role of ['anon', 'authenticated']) assert.equal((await h.one(`SELECT has_function_privilege('${role}','public.release_interrupted_account_deletion(uuid,uuid,uuid,text)','EXECUTE') AS ok`))!.ok, false);
  });
  it('a stop before or after every write converges on the original receipt', { timeout: 1_800_000 }, async () => {
    const probe = await h.requested(), w = h.worker(probe.user);
    assert.equal((await executeAccountDeletion(w.client, probe.user, probe.opts)).ok, true);
    const writes = w.calls.map((call, index) => ({ call, index })).filter(x => !/^(GET|HEAD|storage\.info)/.test(x.call));
    const tally: Record<string, number> = {};
    for (const mode of ['stop-before', 'stop-after'] as Mode[]) for (const { call, index } of writes) {
      const s = await h.requested(), id = (await h.receiptOf(s.generation)).deletion_request_id, label = `${mode} ${index} ${call}`;
      assert.equal((await executeAccountDeletion(h.worker(s.user, { mode, at: (_c, i) => i === index }).client, s.user, s.opts)).ok, false, label);
      let r = await h.receiptOf(s.generation), path: string;
      if (r.status === 'pending') path = 'never claimed, reviewed again';
      else if (r.status === 'completed') path = 'already complete, reconciled';
      else if (r.execution_subject_id) path = await h.authPresent(s.user) ? 'dispatched, account present, held' : 'dispatched, account absent, reconciled';
      else { await age(s.user); assert.deepEqual(await release(s), { ok: true, alreadyReleased: false }, label); path = 'released, reviewed again'; }
      tally[path] = (tally[path] ?? 0) + 1;
      if (path.includes('held')) { assert.equal((await release(s)).error, 'deletion_not_releasable', label); continue; }
      const out = path.includes('reconciled') ? await reconcileAccountDeletion(db.client, id, s.opts) : await executeAccountDeletion(h.worker(s.user).client, s.user, s.opts);
      // A media object claimed for removal but never sent is not sent by a retry
      // (4041). It converges once its absence is confirmed at the provider.
      if (!out.ok) { tally['…then held on an unsent media removal'] = (tally['…then held on an unsent media removal'] ?? 0) + 1;
        assert.ok(h.objects.delete(`post-media/${s.user}/asset.jpg`), label);
        assert.equal((await executeAccountDeletion(h.worker(s.user).client, s.user, s.opts)).ok, true, label); }
      r = await h.receiptOf(s.generation);
      assert.deepEqual([r.deletion_request_id, r.status, r.deleted_counts, r.tombstoned_counts, h.authCount(s.user)],
        [id, 'completed', { posts: 1, media_assets: 1, media_events: 2 }, { posts: 1 }, 1], label);
      assert.deepEqual((await h.content(s.user)).bytes, [], label);
    }
    console.log('TALLY', writes.length, JSON.stringify(tally));
    assert.deepEqual(await h.content(bystander), untouched);
  });
  it('down restores the schema', async () => {
    await db.exec(`UPDATE user_deletion_requests SET earlier_counts_unknown=false`); await db.exec(sql('down.sql'));
    assert.equal((await h.one(`SELECT to_regprocedure('public.release_interrupted_account_deletion(uuid,uuid,uuid,text)') IS NULL AS gone`))!.gone, true);
  });
});
