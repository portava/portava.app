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
} finally {
  await Promise.all(clients.map(c=>c.end()));
  await db.close();
}
