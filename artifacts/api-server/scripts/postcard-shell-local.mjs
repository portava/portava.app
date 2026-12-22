// LOCAL_DB_URL must point to a disposable loopback cluster. All writes use
// the temporary database built by the existing migration replay harness.
import assert from 'node:assert/strict';
import pg from 'pg';
import { openPressedLayoverDb } from '../src/test/db/pressedLayoverDb.ts';

assert.equal(new URL(process.env.LOCAL_DB_URL).hostname, '127.0.0.1');
const db = await openPressedLayoverDb();
const clients = [];
try {
  const url = new URL(db.databaseUrl);
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /^\/pressed_work_/);
  console.log(JSON.stringify(db.report));
  const a = await db.seedUser('author_a');
  const b = await db.seedUser('author_b');
  for (let i=0; i<2; i++) {
    const c = new pg.Client({connectionString: db.databaseUrl, statement_timeout:5000});
    await c.connect();
    clients.push(c);
    await c.query('SET ROLE service_role');
  }
  const [first, second] = clients;
  const request = (c,key,author=a.id,digest='a') => c.query(
    'SELECT public.create_postcard_once($1,$2,$3) AS result',
    [key,digest.repeat(64),{author_id:author,content:'Synthetic caption',visibility:'private',location_city:'Seoul',add_to_passport:true}]
  ).then(r=>r.rows[0].result);
  for (const role of ['anon','authenticated','service_role']) {
    const [row] = await db.query(`SELECT has_table_privilege('${role}','public.postcard_shell_receipts','SELECT,INSERT,UPDATE,DELETE') AS direct,
      has_function_privilege('${role}','public.create_postcard_once(text,text,jsonb)','EXECUTE') AS rpc,
      relrowsecurity AS rls FROM pg_class WHERE oid='public.postcard_shell_receipts'::regclass`);
    assert.deepEqual(row,{direct:false,rpc:role==='service_role',rls:true});
  }
  console.log('PASS restricted grants and RLS');
  for (const commit of [true,false]) {
    const key = commit ? 'draft_one' : 'draft_two';
    await first.query('BEGIN');
    const original = await request(first,key);
    assert.equal(original.replayed,false);
    const waiter = request(second,key);
    const deadline = Date.now()+2500;
    let blocked = false;
    do {
      blocked = (await first.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked',[second.processID])).rows[0].blocked;
    } while (!blocked && Date.now()<deadline);
    await first.query(commit ? 'COMMIT' : 'ROLLBACK');
    const resolved = await waiter;
    assert.ok(blocked);
    assert.equal(resolved.replayed,commit);
    assert.equal(resolved.id===original.id,commit);
    assert.deepEqual(await request(first,key),{id:resolved.id,replayed:true});
    await assert.rejects(request(second,key,a.id,'b'),{code:'P4338'});
    console.log('PASS simultaneous create and '+(commit?'commit':'rollback')+', lost response and changed request');
  }
  const independent = await request(second,'draft_one',b.id);
  assert.equal(independent.replayed,false);
  const [{n}] = await db.query("SELECT count(*)::int AS n FROM public.posts WHERE content='Synthetic caption' AND location_city='Seoul' AND visibility='private'");
  assert.equal(n,3);
  await first.query("UPDATE public.posts SET location_city='Updated' WHERE id=$1",[independent.id]);
  await assert.rejects(request(second,'draft_one',b.id),{code:'P4338'});
  console.log('PASS edited location cannot silently change the approved draft');
  const draft = await request(first,'draft_one');
  await db.exec(`UPDATE public.posts SET status='deleted',deleted_at=now() WHERE id='${draft.id}'`);
  await assert.rejects(request(first,'draft_one'),{code:'P4338'});
  await db.exec(`DELETE FROM public.posts WHERE id='${draft.id}'`);
  await assert.rejects(request(first,'draft_one'),{code:'P4338'});
  console.log('PASS separate authors, original fields and soft and hard deletion');
  await db.exec('REVOKE EXECUTE ON FUNCTION public.create_postcard_once(text,text,jsonb) FROM service_role');
  await assert.rejects(request(first,'draft_two'),{code:'42501'});
  await db.exec('GRANT EXECUTE ON FUNCTION public.create_postcard_once(text,text,jsonb) TO service_role');
  assert.equal((await request(first,'draft_two')).replayed,true);
  console.log('PASS rollback stops writes and recovery preserves receipts');

  // Run both application handlers against the migrated tables. Only the
  // object store and authentication provider are synthetic.
  const { startPressedLayoverApp } = await import('../src/test/db/pressedLayoverApp.ts');
  const { default: postcards } = await import('../src/routes/postcards.ts');
  const { default: sharp } = await import('sharp');
  const jpeg = await sharp({create:{width:32,height:24,channels:3,background:'#357'}}).jpeg().toBuffer();
  const objects = new Map();
  Object.defineProperty(db.client,'storage',{value:{from(bucket) {
    assert.equal(bucket,'post-media');
    return {
      createSignedUploadUrl: async path => ({data:{signedUrl:'https://objects.invalid/'+path},error:null}),
      download: async path => ({data:objects.has(path)? new Blob([objects.get(path)]) : null,error:null}),
      upload: async (path,bytes) => { objects.set(path,bytes); return {data:{path},error:null}; },
    };
  }}});
  await db.setFlags({disable_posting:false,disable_media_uploads:false,media_moderation_classifier_enabled:false});
  const app = await startPressedLayoverApp(db,{extraRouters:[postcards]});
  try {
    const create = () => app.call('POST','/api/postcards/drafts/connected_retry_01',a,{visibility:'private',addToPassport:true});
    const created = await create();
    assert.equal(created.status,201,created.raw);
    const retry = await create();
    assert.equal(retry.status,201,retry.raw);
    assert.equal(retry.body.id,created.body.id);
    const post = created.body.id;
    const payload = {mimeType:'image/jpeg',fileSizeBytes:jpeg.length};
    const slot = await app.call('POST','/api/postcards/'+post+'/media/upload-url',a,payload);
    assert.equal(slot.status,200,slot.raw);
    objects.set(slot.body.path,jpeg);
    const finish = () => app.call('POST','/api/postcards/'+post+'/media/'+slot.body.mediaId+'/complete',a,payload);
    const replies = await Promise.all([finish(),finish()]);
    for (const reply of replies) {
      assert.equal(reply.status,200,reply.raw);
      assert.equal(reply.body.ok,true);
    }
    const again = await finish();
    assert.equal(again.status,200,again.raw);
    const [{count,approved,passport}] = await db.query(`SELECT media_count AS count,
      (SELECT count(*)::int FROM public.post_media WHERE post_id=p.id AND processing_status='ready' AND moderation_status='approved') AS approved,
      (SELECT count(*)::int FROM public.passport_postcards WHERE post_id=p.id) AS passport
      FROM public.posts p WHERE id='${post}'`);
    assert.deepEqual([count,approved,passport],[1,1,1]);
    assert.equal((await create()).status,409,'a completed draft cannot start again');
    // A held file is ready but excluded from the visible media count.
    await first.query("UPDATE public.post_media SET moderation_status='flagged' WHERE post_id=$1",[post]);
    await first.query("UPDATE public.posts SET media_count=0 WHERE id=$1",[post]);
    assert.equal((await create()).status,409,'held media is not an empty draft');
    console.log('PASS a completed or withheld file cannot reopen its original draft');
    console.log('PASS loopback create, replay, slot, concurrent completion and replay with one counted photo and one Passport entry');
  } finally { await app.close(); }
} finally {
  await Promise.all(clients.map(c=>c.end()));
  await db.close();
}
