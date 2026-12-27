/** The same sixteen cases against any version of the service. Each asserts the
 * safe result, so an unsafe version fails. Synthetic accounts, one
 * disposable database, and fake Storage, Auth and vendor replies in memory.
 *
 *   TREE=<checkout>/artifacts/api-server LOCAL_DB_URL=<disposable database> \
 *     node --import tsx/esm --test docs/qualification/claude-erasure-reconciliation/before-after.test.mts
 */
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

const tree = process.env.TREE!;
// Permanent deletion is off everywhere else, and the owner's rulings on single tables are not under test
// here: both are set aside for this process only. Versions from before either have nothing to set aside.
const helper = (name: string) => `${tree}/src/test/helpers/${name}.ts`;
if (existsSync(helper('withoutRulings'))) await import(helper('withoutRulings'));
if (existsSync(helper('permanentDeletionRollout'))) (await import(helper('permanentDeletionRollout'))).enableSyntheticDeletion();
const { openPressedLayoverDb } = await import(`${tree}/src/test/db/pressedLayoverDb.ts`);
const { interruptionHarness, nth } = await import(`${tree}/src/test/helpers/accountDeletionInterruption.ts`);
const { executeAccountDeletion, reconcileAccountDeletion } = await import(`${tree}/src/services/accountDeletion/AccountDeletionService.ts`);
const pg = (await import(`${tree}/node_modules/pg/lib/index.js`)).default;

let db: any, h: any, admin: string, vendor: 'ok' | 'lost' | 'refused' = 'ok';
const redacted: string[] = [];
before(async () => {
  db = await openPressedLayoverDb(); admin = (await db.seedUser('before-after-admin')).id;
  await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`); h = interruptionHarness(db, admin);
  Object.assign(process.env, { IDENTITY_PROVIDER: 'stripe', STRIPE_IDENTITY_SECRET_KEY: 'sk_test_synthetic' });
  globalThis.fetch = (async (target: unknown) => {
    const url = new URL(String(target)); if (url.host !== 'api.stripe.com') throw new Error(`refused ${url.host}`);
    redacted.push(url.pathname.split('/').at(-2)!); if (vendor === 'lost') throw new Error('synthetic timeout');
    if (vendor === 'refused') return new Response('{"error":{"code":"rate_limit"}}', { status: 429 });
    return new Response(JSON.stringify({ id: url.pathname.split('/').at(-2), object: 'identity.verification_session', status: 'verified', redaction: { status: 'processing' } }), { status: 200 });
  }) as typeof fetch;
});
after(async () => { await db?.close(); });

const refuse = (...names: string[]) => (call: string) => { if (names.includes(call)) throw new Error(`synthetic 503 ${call}`); };
const execute = (r: any, reply?: (call: string) => void) => executeAccountDeletion(h.worker(r.user, undefined, reply).client, r.user, r.opts);
async function verified() {
  const r = await h.requested(), reference = `vs_${randomUUID()}`;
  await db.exec(`INSERT INTO identity_verifications(user_id,provider,provider_session_id,provider_verification_ref,status) VALUES('${r.user}','stripe','${reference}','${reference}','verified')`);
  return { ...r, reference };
}
/** The sign-in identity is there, and so is something that still names the vendor's copy. */
const nameable = async (r: any) => (await db.query(`SELECT to_regclass('public.identity_redaction_requests') IS NOT NULL AS yes`))[0].yes // From 2026-12-19.1 on.
  && (await db.query(`SELECT EXISTS(SELECT 1 FROM auth.users WHERE id='${r.user}') AND EXISTS(SELECT 1 FROM identity_redaction_requests WHERE user_id='${r.user}' AND reference='${r.reference}') AS yes`))[0].yes || (await db.query(`SELECT EXISTS(SELECT 1 FROM auth.users WHERE id='${r.user}') AND (EXISTS(SELECT 1 FROM moderation_actions WHERE target_user_id='${r.user}' AND metadata->>'reference'='${r.reference}')
  OR EXISTS(SELECT 1 FROM identity_verifications WHERE user_id='${r.user}' AND '${r.reference}' IN (provider_session_id,provider_verification_ref))) AS yes`))[0].yes;
/** Nothing erased, nothing claimed, and the person may still change their mind. */
async function untouched(r: any) {
  const row = await h.receiptOf(r.generation);
  assert.deepEqual([row.status, row.execution_token, (await h.content(r.user)).posts], ['pending', null, 2]);
  assert.equal((await db.client.rpc('recover_deleted_account', { p_actor: r.user, p_user: r.user, p_generation: r.generation, p_reason: 'synthetic' })).data.ok, true);
}

it('a retry does not ask the identity vendor to erase twice', async () => {
  const r = await verified(); vendor = 'ok';
  await execute(r, refuse('DELETE identity_verifications', 'rpc/erase_memory_for_user'));
  assert.equal((await execute(r)).ok, true);
  assert.equal(redacted.filter(id => id === r.reference).length, 1);
});
it('a vendor that never answered can still be named after the retry', async () => {
  const r = await verified(); vendor = 'lost';
  await execute(r, refuse('rpc/erase_memory_for_user')); vendor = 'ok';
  const retried = await execute(r);
  // Until 2026-12-18.5 the identity stayed and named it. From .6 on, a table without a person does.
  const apart = (await db.query(`SELECT to_regclass('public.identity_copies_unconfirmed') IS NOT NULL AS yes`))[0].yes
    && (await db.query(`SELECT count(*)::int AS n FROM identity_copies_unconfirmed WHERE reference='${r.reference}'`))[0].n === 1;
  assert.ok(retried.warnings.some((text: string) => /identity/.test(text)));
  assert.deepEqual([apart || await nameable(r), redacted.filter(id => id === r.reference).length], [true, 1]);
});
it('a vendor that refused is asked again before the identity goes', async () => {
  const r = await verified(); vendor = 'refused';
  await execute(r); vendor = 'ok';
  assert.equal(await nameable(r), true);
  assert.equal((await execute(r)).ok, true);
  assert.equal(redacted.filter(id => id === r.reference).length, 2);
});
it('a verification the vendor never reported on is asked for by its session', async () => {
  const r = await verified(); vendor = 'ok';
  await db.exec(`UPDATE identity_verifications SET provider_verification_ref=NULL,status='created' WHERE user_id='${r.user}'`);
  assert.equal((await execute(r)).ok, true);
  assert.equal(redacted.filter(id => id === r.reference).length, 1);
});
it('objects whose removal was refused are still reported after the retry', async () => {
  const r = await h.requested(); let removals = 0;
  await execute(r, call => { if (call === 'storage.remove' && ++removals === 3) throw new Error('synthetic 503'); refuse('rpc/erase_memory_for_user')(call); });
  assert.ok(removals >= 3 && (await h.content(r.user)).bytes.length > 0, 'the objects are still there');
  const retried = await execute(r);
  assert.equal(retried.ok, true); // From 2026-12-19.1 on, the retry removes them.
  assert.ok((await h.content(r.user)).bytes.length === 0 || retried.warnings.length > 0, 'the objects are gone, or the completed deletion says that they are not');
});
it('unknown earlier counts stay unknown after two more attempts', async () => {
  const r = await h.requested();
  await db.exec(`UPDATE user_deletion_requests SET status='failed',retry_count=1,execution_started_at=now() WHERE recovery_generation='${r.generation}';
    INSERT INTO media_event_erasure_fences(user_id) VALUES('${r.user}')`); // It had begun to erase.
  await execute(r, refuse('rpc/erase_memory_for_user'));
  const last = await execute(r);
  assert.equal(last.ok, true); assert.ok(last.warnings.some((text: string) => text.includes('unknown')));
});
it('confirming a result never cancels an identity deletion that is still running', async () => {
  const r = await h.requested();
  await executeAccountDeletion(h.worker(r.user, { mode: 'stop-after', at: nth('rpc/prepare_account_auth_deletion') }).client, r.user, r.opts).catch(() => {});
  const { deletion_request_id: request } = await h.receiptOf(r.generation);
  const [gate, auth] = await Promise.all([0, 1].map(async () => { const client = new pg.Client({ connectionString: db.databaseUrl }); await client.connect(); return client; }));
  try {
    await gate.query('BEGIN'); await gate.query('SELECT 1 FROM user_deletion_requests WHERE recovery_generation=$1 FOR UPDATE', [r.generation]);
    const settled = reconcileAccountDeletion(db.client, request, r.opts);
    await new Promise(done => setTimeout(done, 600));
    const removed = auth.query('DELETE FROM auth.users WHERE id=$1', [r.user]).then(() => 'deleted', (error: any) => error.code);
    await new Promise(done => setTimeout(done, 600));
    await gate.query('ROLLBACK');
    assert.equal(await removed, 'deleted'); await settled;
    assert.equal((await reconcileAccountDeletion(db.client, request, r.opts)).ok, true);
  } finally { await Promise.all([gate.end(), auth.end()]); }
});
it('a ledger row stops the deletion before anything is erased', async () => {
  const r = await h.requested();
  await db.exec(`INSERT INTO creator_attributions(creator_type,subject_kind,subject_id,value_event,attribution_basis,beneficiary_user_id,rule_version,idempotency_key)
    VALUES('trail_builder','trail','${randomUUID()}','route_completion','seam_no_producer','${r.user}','creator-rules/trail-builder/v1','${randomUUID()}')`);
  assert.equal((await execute(r)).ok, false); await untouched(r);
});
it("another traveller's booking stops a Buddy's deletion before anything is erased", async () => {
  const r = await h.requested(), other = (await db.seedUser(`before-after-${randomUUID().slice(0, 6)}`)).id;
  await db.exec(`INSERT INTO rent_buddy_profiles(user_id,city) VALUES('${r.user}','SYNTHETIC');
    INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,booking_date,duration_h,city,category,status) SELECT id,'${other}',current_date,1,'SYNTHETIC','local_guide','completed' FROM rent_buddy_profiles WHERE user_id='${r.user}'`);
  const refused = await execute(r);
  assert.equal(refused.ok, false); await untouched(r);
  assert.ok(refused.steps.some((step: any) => !step.ok && /rent_a_buddy_records/.test(step.error ?? '')), 'refused for the booking, not for a table it could not read');
});
it('an open dispute stops the deletion before anything is erased', async () => {
  const r = await h.requested(), buddy = (await db.seedUser('before-after-buddy')).id;
  await db.exec(`INSERT INTO rent_buddy_profiles(user_id,city) VALUES('${buddy}','SYNTHETIC');
    WITH booked AS (INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,booking_date,duration_h,city,category,status) SELECT id,'${r.user}',current_date,1,'SYNTHETIC','local_guide','disputed' FROM rent_buddy_profiles WHERE user_id='${buddy}' RETURNING id)
    INSERT INTO rent_buddy_disputes(booking_id,raised_by,reason,status) SELECT id,'${buddy}',(enum_range(null::rent_buddy_dispute_reason))[1],'open' FROM booked`);
  assert.equal((await execute(r)).ok, false); await untouched(r);
});
it('an account with the default Saved collection can be deleted', async () => {
  const r = await h.requested();
  await db.exec(`INSERT INTO collections(owner_id,name,is_default,position) VALUES('${r.user}','Saved',true,0)`);
  assert.equal((await execute(r)).ok, true); assert.equal(await h.authPresent(r.user), false);
});
it('the chat of their own circle stops the deletion before anything is erased', async () => {
  const r = await h.requested();
  await db.exec(`INSERT INTO message_threads(thread_type,circle_owner_id,title) VALUES('circle','${r.user}','SYNTHETIC')`);
  assert.equal((await execute(r)).ok, false); await untouched(r);
});
it('an account that shared a post into a moment without a caption can be deleted', async () => {
  const r = await h.requested(), other = (await db.seedUser(`before-after-${randomUUID().slice(0, 6)}`)).id;
  await db.exec(`WITH trip AS (INSERT INTO trips(title,destination_city,owner_id) VALUES('SYNTHETIC','SYNTHETIC','${other}') RETURNING id),
      moment AS (INSERT INTO shared_moments(owner_id,title,trip_id) SELECT '${other}','SYNTHETIC',id FROM trip RETURNING id)
    INSERT INTO shared_moment_contributions(moment_id,contributor_id,post_id) SELECT moment.id,'${r.user}',posts.id FROM moment,posts WHERE posts.author_id='${r.user}'`);
  assert.equal((await execute(r)).ok, true); assert.equal(await h.authPresent(r.user), false);
});
it('an account whose shared post has a reply from somebody else can be deleted', async () => {
  const r = await h.requested(), id = randomUUID();
  await db.exec(`BEGIN; INSERT INTO posts(id,author_id,content,visibility,status,post_reference_id) VALUES('${id}','${r.user}','Shared to profile','public','active','${id}');
    INSERT INTO post_destination_references(id,owner_id,profile_post_id,operation_id,intent_hash) VALUES('${id}','${r.user}','${id}','${randomUUID()}','${'a'.repeat(64)}'); COMMIT;
    INSERT INTO posts_comments(post_id,user_id,body) VALUES('${id}','${admin}','Retained reply')`);
  assert.equal((await execute(r)).ok, true); assert.equal(await h.authPresent(r.user), false);
});
// Rows like these are older than the triggers that now refuse them.
const unguarded = (sql: string) => db.exec(`BEGIN; SET LOCAL session_replication_role=replica; ${sql}; COMMIT`);
const post = (id: string, user: string, columns: string, values: string) => `INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${id}','${user}','SYNTHETIC','private','active');
  INSERT INTO post_media(post_id,user_id,media_type,mime_type,${columns}) VALUES('${id}','${user}','image','image/jpeg',${values})`;
it('an old post of somebody else that names their photo stops the deletion before anything is erased', async () => {
  const r = await h.requested(), other = (await db.seedUser('before-after-poster')).id;
  await unguarded(post(randomUUID(), other, 'storage_path', `'${r.user}/asset.jpg'`));
  assert.equal((await execute(r)).ok, false); await untouched(r);
});
it('a photo sent in for somebody else does not take the files of that person with it', async () => {
  const r = await h.requested(), other = (await db.seedUser('before-after-owner')).id, mine = `${r.user}/1700000000002.jpg`, theirs = ['thumb', 'feed'].map(kind => `${other}/1700000000003.${kind}.jpg`);
  for (const path of [mine, ...theirs]) h.objects.add(`post-media/${path}`);
  await unguarded(`INSERT INTO media_assets(owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,size_bytes,width,height,moderation_status,processing_status) VALUES('${other}','${r.user}','post-media','${mine}','image','image/jpeg',100,10,10,'approved','ready');
    ${post(randomUUID(), other, 'storage_path,thumbnail_storage_path,feed_storage_path', `'${mine}','${theirs[0]}','${theirs[1]}'`)}`);
  await execute(r);
  assert.deepEqual(theirs.filter(path => !h.objects.has(`post-media/${path}`)), []);
});
