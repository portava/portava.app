import assert from 'node:assert/strict';
import { spawn, fork } from 'node:child_process';
import { randomBytes, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { bookingOwnerWorld } from '../../../../artifacts/api-server/src/test/db/bookingOwnerWorld.ts';
import { scalar } from '../../../../artifacts/api-server/src/test/db/localDb.ts';
import { localDatabase } from '../../migration-crosswalk-dec18/local-database.mjs';
import { iso } from './observations.mjs';

const api = fileURLToPath(new URL('../../../../artifacts/api-server/',import.meta.url));
const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function stop(child,signal='SIGTERM') {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child,'exit');
  child.kill(signal);
  await done;
}
async function message(child) {
  const timer = AbortSignal.timeout(30000);
  const abort = new AbortController();
  const signal = AbortSignal.any([timer,abort.signal]);
  try {
    return await Promise.race([
      once(child,'message',{signal}).then(([value])=>value),
      once(child,'exit',{signal}).then(([code])=>{throw Error('API exited: '+code);}),
    ]);
  } finally { abort.abort(); }
}

// Call only with the same isolated template and cluster identifier as the
// regression job. The template is cloned, never changed by the adapter.
export async function environment() {
  const target = localDatabase();
  assert.equal(target.database,'portava_local');
  assert.equal(target.user,'postgres');
  assert.match(process.env.PORTAVA_TEST_CLUSTER_ID ?? '',/^\d+$/);
  assert.equal(scalar('SELECT system_identifier FROM pg_control_system()'),process.env.PORTAVA_TEST_CLUSTER_ID);
  assert.ok(process.env.HELDOUT_PGRST,'Missing local PostgREST binary');
  const world = await bookingOwnerWorld('journey');
  const { all,one } = world.root;
  const login = 'journey_' + randomBytes(10).toString('hex');
  const secret = randomBytes(48).toString('base64url');
  const raw = encoded({alg:'HS256',typ:'JWT'})+'.'+encoded({role:'service_role',exp:Math.floor(Date.now()/1000)+3600});
  const service = raw+'.'+createHmac('sha256',secret).update(raw).digest('base64url');
  let gateway,origin,server,base,created=false,closed=false,now=0;
  async function close() {
    if (closed) return;
    closed=true;
    try {
      await stop(server,'SIGKILL');
      await stop(gateway);
      if (created) await all('DROP ROLE '+login);
    } finally { await world.close(); }
  }
  async function start() {
    server = fork(fileURLToPath(new URL('api-process.mjs',import.meta.url)),[],{
      cwd:api,execArgv:['--import','tsx/esm'],
      env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',
        SUPABASE_URL:'http://127.0.0.1:9',SUPABASE_SERVICE_ROLE_KEY:'dummy'},
    });
    const ready = message(server);
    server.send({origin,service});
    base = (await ready).base;
    assert.match(base,/^http:\/\/127\.0\.0\.1:\d+\/api$/);
  }
  async function overlap(ids,ready,releases) {
    // A tuple waiter can be queued behind another waiter. Follow the blocking
    // chain to this transaction so unrelated locks cannot stand in for overlap.
    const hold=await world.hold('SELECT id,pg_backend_pid() AS pid FROM roam_occurrences WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[ids]);
    let replies,waiting;
    try {
      assert.equal(hold.rows.length,new Set(ids).size,'missing occurrence lock');
      replies=Promise.allSettled(ready.map(async run=>run()));
      for (let i=0;i<200;i++) {
        waiting=await one(`WITH RECURSIVE waiters AS MATERIALIZED (
            SELECT pid,pg_blocking_pids(pid) AS blockers,query FROM pg_stat_activity
            WHERE datname=current_database() AND usename=$1 AND wait_event_type='Lock'
          ), blocked(pid) AS (
            SELECT $2::int UNION
            SELECT w.pid FROM waiters w JOIN blocked b ON b.pid=ANY(w.blockers)
          )
          SELECT count(*) FILTER (WHERE position('roam_admission_command' in query)>0)=$3
             AND count(*) FILTER (WHERE position('roam_recovery_action' in query)>0)=$4
          FROM waiters JOIN blocked USING(pid)`,[login,hold.rows[0].pid,ready.length-releases,releases]);
        if (waiting) break;
        await sleep(20);
      }
    } finally { await hold.release(); }
    const results=await replies;
    assert.ok(waiting,'concurrent commands did not overlap on the held occurrences');
    return results.map(r=>{if (r.status==='rejected') throw r.reason; return r.value;});
  }
  async function advance(tick) {
    assert.ok(Number.isSafeInteger(tick) && tick>=now,'invalid or backwards tick');
    await all('UPDATE journey_clock.instant SET t=$1',[iso(tick)]);
    now=tick;
  }
  async function issue(target,race) {
    const marker=message(server);
    server.send({issue:target,race});
    const result=await marker;
    if (result.failure) throw new Error(result.failure);
    return result.issued;
  }
  async function dispatch(interrupt) {
    const marker=message(server);
    server.send({dispatch:true,interrupt});
    const result=await marker;
    if (result.failure) throw new Error(result.failure);
    if (!interrupt) return result.state;
    assert.equal(result.interrupted,interrupt,'Worker did not reach provider transaction');
    await stop(server,'SIGKILL');
    assert.equal(server.signalCode,'SIGKILL');
    await start();
  }
  async function send(actor,path,body,interrupt) {
    assert.match(path,/^\/roam\//);
    const marker = interrupt && message(server);
    const response = fetch(base+path,{
      method:body ? 'POST':'GET',signal:AbortSignal.timeout(30000),
      headers:{Authorization:'Bearer fixture:'+actor,'Content-Type':'application/json',
        ...(interrupt ? {'x-interrupt':interrupt}:{})},
      body:body && JSON.stringify(body),
    });
    if (interrupt) {
      const receipt = response.then(()=>{throw Error('Unexpected reply before interruption');},()=>null);
      const reached = await Promise.race([marker,receipt]);
      assert.equal(reached?.interrupted,interrupt);
      await stop(server,'SIGKILL');
      assert.equal(server.signalCode,'SIGKILL');
      await receipt;
      await start();
      return;
    }
    const r = await response;
    return {status:r.status,body:await r.json()};
  }
  try {
    await world.script(readFileSync(new URL('clock.sql',import.meta.url),'utf8'));
    await all("INSERT INTO feature_flags(flag,enabled) SELECT flag,true FROM unnest($1::text[]) flag ON CONFLICT(flag) DO UPDATE SET enabled=true",
      [['roam_activity_enabled','roam_assisted_offers_enabled','roam_public_live_plans_enabled','shared_moments_enabled','external_places_enabled','live_places_enabled','place_days_enabled']]);
    await all('CREATE ROLE '+login+' LOGIN NOINHERIT');
    created=true;
    await all('GRANT service_role, anon TO '+login);
    const socket=createServer();
    socket.listen(0,'127.0.0.1');
    await once(socket,'listening');
    const port=socket.address().port;
    await new Promise(resolve=>socket.close(resolve));
    origin='http://127.0.0.1:'+port;
    gateway=spawn(process.env.HELDOUT_PGRST,[],{stdio:'ignore',env:{
      PATH:process.env.PATH,PGRST_DB_URI:'postgresql://'+login+'@127.0.0.1:'+target.port+'/'+world.name,
      PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_SERVER_HOST:'127.0.0.1',
      PGRST_SERVER_PORT:String(port),PGRST_JWT_SECRET:secret,
    }});
    await once(gateway,'spawn');
    for (let i=0;;i++) {
      if (await fetch(origin+'/feature_flags?select=flag&limit=1',{headers:{Authorization:'Bearer '+service}})
        .then(async r=>{await r.text();return r.ok;},()=>false)) break;
      assert.ok(i<150 && gateway.exitCode===null,'PostgREST did not start');
      await sleep(100);
    }
    await start();
    return {all,one,send,issue,dispatch,advance,close,overlap,get now(){return now;},
      async restart(tick=now){
        await stop(server,'SIGKILL');
        assert.equal(server.signalCode,'SIGKILL');
        await advance(tick);
        await start();
      }};
  } catch (e) {await close();throw e;}
}
