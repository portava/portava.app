// LOCAL_DB_URL must point to a disposable loopback cluster. All writes use
// the temporary database built by the existing migration replay harness.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
  const admit = (c,room,user,id,prev=null,role='listener') => c.query(
    'SELECT public.admit_group_call($1,$2,$3,$4,$5,$6,$7,true) AS result',
    [room,user,id,role,prev?.status??null,prev?.role??null,prev?.join_id??null]).then(r=>r.rows[0].result);
  const close = (c,room) => c.query('SELECT public.end_empty_group_call($1,clock_timestamp()) AS won',[room]).then(r=>r.rows[0].won);
  const read = async (room,user=b.id) => (await first.query(
    'SELECT * FROM public.call_participants WHERE call_id=$1 AND user_id=$2',[room,user])).rows[0];
  const newRoom = async () => {
    const id = randomUUID();
    await first.query("INSERT INTO public.call_sessions(id,call_type,context_type,context_id,room_name,started_by,status) VALUES ($1,'group_voice','event',$2,$3,$4,'active')",
      [id,randomUUID(),'fixture_'+id,a.id]);
    return id;
  };
  async function race(write,wait,expected,rollback=false) {
    await first.query('BEGIN');
    try {
      await write();
      const waiter = wait();
      const until = Date.now()+2000;
      let blocked = false;
      do {
        blocked = (await first.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked',[second.processID])).rows[0].blocked;
      } while (!blocked && Date.now()<until);
      await first.query(rollback?'ROLLBACK':'COMMIT');
      assert.equal(await waiter,expected);
      assert.ok(blocked,'expected a real row lock wait');
    } catch(error) { await first.query('ROLLBACK'); throw error; }
  }
  const routines = ['public.admit_group_call(uuid,uuid,uuid,text,text,text,uuid,boolean)','public.end_empty_group_call(uuid,timestamptz)'];
  for (const name of routines) {
    const permissions = (await first.query(`SELECT prosecdef,proconfig,has_function_privilege('anon',oid,'EXECUTE') AS anon,
      has_function_privilege('authenticated',oid,'EXECUTE') AS client,has_function_privilege('service_role',oid,'EXECUTE') AS service
      FROM pg_proc WHERE oid=$1::regprocedure`,[name])).rows[0];
    assert.deepEqual(permissions,{prosecdef:false,proconfig:['search_path=pg_catalog'],anon:false,client:false,service:true});
  }
  console.log('PASS service role only, invoker permissions and pinned search path');
  const kick = (room) => first.query("UPDATE public.call_participants SET status='removed' WHERE call_id=$1 AND user_id=$2 AND status='joined'",[room,b.id]);
  for (const rollback of [false,true]) {
    const room = await newRoom();
    assert.equal(await admit(first,room,a.id,randomUUID(),null,'host'),'joined');
    assert.equal(await admit(first,room,b.id,randomUUID()),'joined');
    const before = await read(room);
    const next = randomUUID();
    await race(()=>kick(room),()=>admit(second,room,b.id,next,before),rollback?'joined':'removed_from_room',rollback);
    const after = await read(room);
    assert.equal(after.id,before.id);
    assert.equal(after.status,rollback?'joined':'removed');
    assert.equal(after.join_id,rollback?next:before.join_id);
    const mine = async () => {
      await second.query('BEGIN');
      await second.query('SET LOCAL ROLE authenticated');
      await second.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[b.id]);
      const rows = await second.query('SELECT user_id FROM public.call_participants WHERE call_id=$1',[room]);
      await second.query('ROLLBACK');
      return rows.rows.map(row=>row.user_id);
    };
    assert.equal((await mine()).includes(a.id),rollback);
    if (!rollback) assert.equal(await admit(second,room,b.id,randomUUID()),'removed_from_room');
    console.log('PASS blocked rejoin on '+(rollback?'rollback':'removal')+' and authenticated roster visibility');
  }
  {
    const room = await newRoom();
    const id = randomUUID();
    await race(async()=>assert.equal(await admit(first,room,b.id,id),'joined'),()=>close(second,room),false);
    assert.equal((await read(room)).join_id,id);
    const prior = await read(room);
    await race(()=>first.query("UPDATE public.call_participants SET status='left',left_at=clock_timestamp() WHERE call_id=$1",[room]),
      ()=>admit(second,room,b.id,randomUUID(),prior),'changed');
    const left = await read(room);
    await race(async()=>assert.equal(await close(first,room),true),()=>admit(second,room,b.id,randomUUID(),left),'room_terminated');
    assert.equal(await close(second,room),false);
    console.log('PASS last leave and admission in both lock orders, stale join and duplicate close');
  }
  {
    const room = await newRoom();
    assert.equal(await admit(first,room,b.id,randomUUID()),'joined');
    const prior = await read(room);
    await race(()=>first.query("UPDATE public.call_participants SET role='speaker' WHERE call_id=$1",[room]),
      ()=>admit(second,room,b.id,randomUUID(),prior),'changed');
    const promoted = await read(room);
    assert.equal(promoted.role,'speaker');
    assert.equal(await admit(second,room,b.id,randomUUID(),promoted,'speaker'),'joined');
    await race(()=>first.query("UPDATE public.call_participants SET status='left' WHERE call_id=$1",[room]),
      ()=>second.query("UPDATE public.call_participants SET status='removed' WHERE call_id=$1 AND user_id=$2 AND status IN ('joined','left') AND role IN ('participant','listener','speaker')",[room,b.id]).then(r=>r.rowCount),1);
    assert.equal((await read(room)).status,'removed');
    assert.equal(await admit(second,room,b.id,randomUUID(),promoted,'speaker'),'removed_from_room');
    console.log('PASS overlapping promotion, stale role, and removal after a concurrent departure');
  }
  const room = await newRoom();
  const hostKey = randomUUID();
  assert.equal(await admit(first,room,a.id,hostKey,null,'host'),'joined');
  await db.exec('REVOKE EXECUTE ON FUNCTION '+routines.join(',')+' FROM service_role');
  await assert.rejects(admit(second,room,b.id,randomUUID()),{code:'42501'});
  await assert.rejects(close(second,room),{code:'42501'});
  await db.exec('GRANT EXECUTE ON FUNCTION '+routines.join(',')+' TO service_role');
  assert.equal((await read(room,a.id)).join_id,hostKey);
  console.log('PASS pause, resume and preservation of existing membership');
  const { startPressedLayoverApp } = await import('../src/test/db/pressedLayoverApp.ts');
  const { default: routes, _setTestCallDeps } = await import('../src/routes/calls.ts');
  const { makeCallStore } = await import('../src/lib/calls/callStoreAdapter.ts');
  const { reconcileWebhookEvent } = await import('../src/lib/calls/callReconciler.ts');
  const { mintCallToken } = await import('../src/lib/calls/livekitService.ts');
  const adapter = makeCallStore(db.client);
  let removeDuringGrant = false;
  let ends = 0;
  const admin = {endRoom:async()=>{ ends++; },removeParticipant:async()=>{}};
  _setTestCallDeps({
    makeGateway:()=>({isSessionTerminated:async()=>false,wasRemovedFromCall:async()=>false,
      eventStaffRole:async()=>null,eventRoomIneligibility:async()=>null}),
    mintToken:async opts=>{
      if (removeDuringGrant) await kick(room);
      return mintCallToken({...opts,env:{url:'wss://local.invalid',apiKey:'fixture',apiSecret:'x'.repeat(40)}});
    },
    livekitUrl:()=> 'wss://local.invalid',roomAdmin:()=>admin,
  });
  const app = await startPressedLayoverApp(db,{extraRouters:[routes]});
  try {
    const path = '/api/calls/'+room;
    const join = () => app.call('POST',path+'/join',b,{joinVersion:1});
    const leave = joinId => app.call('POST',path+'/leave',b,{joinId});
    const entry = await join();
    assert.equal(entry.status,200);
    const old = entry.body.joinId;
    const claims = JSON.parse(Buffer.from(entry.body.token.split('.')[1],'base64url'));
    assert.equal(claims.attributes.portavaJoin,old);
    assert.equal(claims.video.canPublish,false);
    assert.equal((await read(room)).join_id,old);
    assert.equal((await leave(old)).status,200);
    assert.equal((await read(room)).status,'left');
    const current = (await join()).body.joinId;
    assert.ok(current && current!==old);
    assert.equal((await leave(old)).status,409);
    assert.equal((await leave(undefined)).status,409);
    const signal = (event,joinId) => reconcileWebhookEvent(adapter,admin,{event,
      room:{name:'fixture_'+room},participant:{identity:b.id,attributes:{portavaJoin:joinId}}},new Date().toISOString());
    await signal('participant_left',old);
    assert.equal((await read(room)).status,'joined');
    removeDuringGrant = true;
    const denied = await join();
    assert.equal(denied.status,403);
    assert.equal(denied.body.token,undefined);
    await signal('participant_joined',current);
    await signal('participant_left',current);
    assert.equal((await read(room)).status,'removed');
    const closeHost = () => app.call('POST',path+'/leave',a,{joinId:hostKey});
    const replies = await Promise.all([closeHost(),closeHost()]);
    assert.deepEqual(replies.map(r=>r.body.status),['ended','ended']);
    assert.equal(ends,1);
    assert.equal((await read(room)).status,'removed');
    assert.equal((await adapter.getSession(room)).status,'ended');
    console.log('PASS duplicate final leave calls terminated the room once');
    console.log('PASS mounted API, signed listener attribute, rejoin, late HTTP and media, removal during signing');
  } finally { _setTestCallDeps(null); await app.close(); }
} finally {
  await Promise.all(clients.map(c=>c.end()));
  await db.close();
}
