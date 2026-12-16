import {it} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {HAVE_DB,exec,scalar,seedUser,deleteUser} from './localDb.ts';
it('accepts only the visible served identity, preserves its first observation through corrections', {skip:!HAVE_DB},()=>{
  const viewer=seedUser('visible'),other=seedUser('outsider'),session=randomUUID(),item=randomUUID(),id=randomUUID();
  const token=randomUUID().replaceAll('-','').slice(0,22);
  const record=(who=viewer,load=session,entity=item,surface='discovery')=>scalar(`SELECT discovery_note_visible('${who}','${entity}','${surface}','${token}','${load}')`);
  try{
    exec(`INSERT INTO rank_events(id,user_id,item_id,item_kind,position,surface,session_id,recommendation_id) VALUES('${id}','${viewer}','${item}','place',0,'discovery','${session}','${token}')`);
    assert.equal(record(other),'f');assert.equal(record(viewer,randomUUID()),'f');assert.equal(record(viewer,session,randomUUID()),'f');
    assert.equal(record(viewer,session,item,'compass'),'f');
    assert.equal(scalar(`SELECT first_visible_at IS NULL FROM rank_events WHERE id='${id}'`),'t');
    assert.equal(record(),'t');const first=scalar(`SELECT first_visible_at FROM rank_events WHERE id='${id}'`);
    exec(`UPDATE rank_events SET outcome='save' WHERE id='${id}'`);assert.equal(record(),'t');
    assert.equal(scalar(`SELECT first_visible_at FROM rank_events WHERE id='${id}'`),first);
    assert.equal(scalar(`SELECT outcome FROM rank_events WHERE id='${id}'`),'save');
    const conflict=randomUUID();
    exec(`INSERT INTO rank_events(id,user_id,item_id,item_kind,position,surface,session_id,recommendation_id)
      VALUES(gen_random_uuid(),'${viewer}','${conflict}','place',0,'discovery','${session}','${token}')`);
    assert.equal(record(),'f');assert.equal(record(viewer,session,conflict),'f');
    assert.equal(scalar(`SELECT first_visible_at FROM rank_events WHERE id='${id}'`),first);
  }finally{deleteUser(viewer);deleteUser(other);}
});

it('retains the first visible signed Compass pick under its own viewer and item', {skip:!HAVE_DB},()=>{
  const viewer=seedUser('visible_compass'),other=seedUser('other_compass'),item=randomUUID(),token=randomUUID();
  try {
    exec(`INSERT INTO compass_served_recommendations(user_id,item_id,recommendation_id,explanation_key,item_type)
      VALUES('${viewer}','${item}','${token}','fixture','place')`);
    const mark=(actor:string,id:string)=>scalar(`SELECT compass_note_visible('${actor}','${id}','${token}')`);
    assert.equal(mark(other,item),'f');assert.equal(mark(viewer,'other'),'f');assert.equal(mark(viewer,item),'t');
    const seen=()=>scalar(`SELECT first_visible_at FROM compass_served_recommendations WHERE recommendation_id='${token}'`);
    const first=seen();assert.ok(first);assert.equal(mark(viewer,item),'t');assert.equal(seen(),first);
    exec(`UPDATE compass_served_recommendations SET revoked_at=now(),revocation_reason='operator' WHERE recommendation_id='${token}'`);
    assert.equal(mark(viewer,item),'f');assert.equal(seen(),first);
  } finally {deleteUser(viewer);deleteUser(other);}
});

import { Client } from 'pg';
import { currentDatabaseUrl } from './localDb.ts';
import { pressedPostgresServer } from './pressedPostgres.ts';

it('rejects a delayed Compass view when withdrawal wins the row lock', {skip:!HAVE_DB},async()=>{
  const connectionString=pressedPostgresServer(currentDatabaseUrl()).toString();
  const holder=new Client({connectionString}), observer=new Client({connectionString});
  const viewer=seedUser('compass_withdraw'), item=randomUUID(), token=randomUUID();
  try {
    await holder.connect();
    await observer.connect();
    await holder.query(`INSERT INTO compass_served_recommendations(user_id,item_id,recommendation_id,explanation_key,item_type)
      VALUES($1,$2,$3,'fixture','place')`,[viewer,item,token]);
    const pid=(await observer.query('SELECT pg_backend_pid() id')).rows[0].id;
    await observer.query("SET statement_timeout='8s'");
    await observer.query('SET ROLE service_role');
    await holder.query('BEGIN');
    await holder.query("UPDATE compass_served_recommendations SET revoked_at=now(),revocation_reason='user_withdrawn' WHERE recommendation_id=$1",[token]);
    const pending=observer.query('SELECT public.compass_note_visible($1,$2,$3) accepted',[viewer,item,token])
      .then(r=>r.rows[0].accepted,(e:unknown)=>String(e));
    const until=Date.now()+5000;
    let blocked=false;
    while (!blocked && Date.now()<until) {
      blocked=(await holder.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) waiting',[pid])).rows[0].waiting;
      if (!blocked) await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.ok(blocked,'the delayed view waited on the withdrawal');
    await holder.query('COMMIT');
    assert.equal(await pending,false);
    assert.equal(scalar(`SELECT first_visible_at IS NULL FROM compass_served_recommendations WHERE recommendation_id='${token}'`),'t');
    for (const role of ['anon','authenticated','service_role']) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}','public.compass_note_visible(uuid,text,text)','execute')`),role==='service_role'?'t':'f');
    }
  } finally {
    await holder.end();
    await observer.end();
    deleteUser(viewer);
  }
});

it('a retained event save rechecks a committed block after waiting on its response', {skip:!HAVE_DB},async t=>{
  const connectionString=pressedPostgresServer(currentDatabaseUrl()).toString();
  const holder=new Client({connectionString}), writer=new Client({connectionString});
  const viewer=seedUser('menu_actor'), host=seedUser('menu_host');
  const event=randomUUID(), device=randomUUID();
  try {
    await holder.connect();
    await writer.connect();
    exec(`INSERT INTO events(id,host_id,title,city,state,visibility,starts_at,ends_at)
      VALUES('${event}','${host}','Walk','Tokyo','open','public',now()+interval '1 day',now()+interval '2 days');
      INSERT INTO event_menu_evidence_actors VALUES ('${viewer}',true)`);
    await writer.query("SET ROLE service_role; SET statement_timeout='10s'");
    const issue=async()=> (await writer.query(
      "SELECT event_menu_legacy_list($1,$2,'pulse',NULL,'Tokyo',ARRAY[$3::uuid]) page",[viewer,device,event]
    )).rows[0].page;
    const page=await issue();
    assert.deepEqual(page.items,[event]);
    const args=[viewer,device,page.response,event];
    const visible=async()=> (await writer.query(
      "SELECT event_menu_legacy_action($1,$2,$3,$4,'visible_impression',NULL,NULL,NULL) status",args
    )).rows[0].status;
    assert.equal(await visible(),'accepted');
    const save=()=>writer.query('SELECT event_menu_owned_save($1,$2,$3,$4) status',args);
    const pid=(await writer.query('SELECT pg_backend_pid() pid')).rows[0].pid;
    for (const stage of ['receipt','bookmark']) {
      await holder.query('BEGIN');
      if (stage === 'bookmark') await holder.query('LOCK TABLE event_saves IN SHARE MODE');
      else await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1,4086))',[page.response]);
      const waiting=save().then(res=>res.rows[0].status,(err:unknown)=>(err as {code?:string}).code);
      const until=Date.now()+5000;
      let blocked=false;
      while (!blocked && Date.now()<until) {
        blocked=(await holder.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) waiting',[pid])).rows[0].waiting;
        if (!blocked) await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.ok(blocked,'the save must actually wait for this transaction');
      await holder.query('INSERT INTO blocks(blocker_id,blocked_id) VALUES($1,$2)',[host,viewer]);
      await holder.query('COMMIT');
      const status=await waiting;
      const count=scalar(`SELECT count(*) FROM event_saves WHERE event_id='${event}'`);
      t.diagnostic(stage+' wait returned '+status+' with '+count+' bookmarks');
      assert.equal(status,'42501');
      assert.deepEqual((await issue()).items,[]);
      assert.equal(count,'0');
      assert.equal(scalar(`SELECT count(*) FROM event_menu_legacy_actions WHERE event='${event}'`),'1');
      await holder.query('DELETE FROM blocks WHERE blocker_id=$1 AND blocked_id=$2',[host,viewer]);
    }
    args[2]=(await issue()).response;
    assert.equal(await visible(),'accepted');
    assert.equal((await save()).rows[0].status,'accepted');
    assert.equal((await save()).rows[0].status,'already_saved');
    assert.equal(scalar(`SELECT count(*) FROM event_saves WHERE event_id='${event}'`),'1');
  } finally {
    await holder.end();
    await writer.end();
    exec(`DELETE FROM events WHERE id='${event}'`);
    deleteUser(viewer);
    deleteUser(host);
  }
});
