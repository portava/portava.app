import {readFileSync} from 'node:fs';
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

// Migration 4355. Each schedule waits for a real blocker, including insertion
// of a previously absent block or mute. No guessed interleavings.
it('serializes Discovery community writes with a committed or rolled-back withdrawal', {skip: !HAVE_DB}, async t => {
  const connectionString = pressedPostgresServer(currentDatabaseUrl()).toString();
  const holder = new Client({connectionString}), waiting = new Client({connectionString});
  const viewer = seedUser('disc_write'), author = seedUser('disc_source');
  const place = randomUUID();
  let history = 0;
  const accessChanges = {
    'author block': `INSERT INTO blocks(blocker_id,blocked_id) VALUES('${author}','${viewer}')`,
    'viewer block': `INSERT INTO blocks(blocker_id,blocked_id) VALUES('${viewer}','${author}')`,
    'mute': `INSERT INTO user_mutes(muter_id,muted_id) VALUES('${viewer}','${author}')`,
    'author standing': `UPDATE profiles SET account_status='deactivated' WHERE id='${author}'`,
    'moderation': `UPDATE discovery_places SET status='removed' WHERE id='${place}'`,
  };
  try {
    await holder.connect();
    await waiting.connect();
    await holder.query(`INSERT INTO discovery_places(id,city,name,place_type,submitted_by)
      VALUES('${place}','Fixture','Community race','traveler_pick','${author}')`);
    await waiting.query("SET statement_timeout='8s'; SET ROLE service_role");
    const pid = (await waiting.query('SELECT pg_backend_pid() pid')).rows[0].pid;
    for (const [change, withdrawal] of Object.entries(accessChanges)) {
      for (const name of ['visible', 'bookmark', 'credit']) {
        for (const order of ['withdraw first', 'rollback withdrawal', 'write first']) {
          const label = [change, name, order].join(' / ');
          const event = randomUUID(), session = randomUUID();
          const stamp = randomUUID().replaceAll('-', '').slice(0, 22);
          const write = name === 'visible'
            ? `SELECT discovery_note_visible('${viewer}','${place}','discovery','${stamp}','${session}') accepted`
            : name === 'bookmark'
            ? `SELECT discovery_save_community_place('${viewer}','${place}') accepted`
            : `UPDATE rank_events SET outcome='trip_add',outcome_at=now(),outcome_client_event_id=gen_random_uuid()
                 WHERE id='${event}' AND outcome='impression' RETURNING true accepted`;
          await holder.query(`
            DELETE FROM blocks WHERE (blocker_id,blocked_id) IN (('${author}','${viewer}'),('${viewer}','${author}'));
            DELETE FROM user_mutes WHERE muter_id='${viewer}' AND muted_id='${author}';
            UPDATE profiles SET account_status='active' WHERE id='${author}';
            DELETE FROM discovery_place_saves WHERE user_id='${viewer}' AND place_id='${place}';
            UPDATE discovery_places SET status='active',saved_count=0 WHERE id='${place}';
            INSERT INTO rank_events(id,user_id,item_id,item_kind,position,surface,session_id,recommendation_id,features,first_visible_at)
              VALUES('${event}','${viewer}','${place}','place',0,'discovery','${session}','${stamp}','{"servePoint":10}',
                ${name === 'credit' ? 'statement_timestamp()' : 'NULL'});
          `);
          const firstWrite = order === 'write first';
          await holder.query('BEGIN');
          if (firstWrite) {
            await holder.query('SET LOCAL ROLE service_role');
            assert.equal((await holder.query(write)).rows[0].accepted, true, label);
          } else {
            await holder.query(withdrawal);
          }
          const pending = waiting.query(firstWrite ? withdrawal : write)
            .then(res => firstWrite ? res.rowCount === 1 : res.rows[0]?.accepted, (e: unknown) => (e as {code?: string}).code);
          const until = Date.now() + 5000;
          let blocked = false;
          while (!blocked && Date.now() < until) {
            blocked = (await holder.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) waiting',[pid])).rows[0].waiting;
            if (!blocked) await new Promise(resolve => setTimeout(resolve, 5));
          }
          assert.ok(blocked, label + ' must wait on the other transaction');
          await holder.query(order === 'rollback withdrawal' ? 'ROLLBACK' : 'COMMIT');
          const allowed = order !== 'withdraw first';
          assert.equal(await pending, allowed ? true : 'PT409', label);
          const actual = (await holder.query(`
            SELECT first_visible_at IS NOT NULL seen, outcome, outcome_client_event_id IS NOT NULL keyed,
              (SELECT count(*)::integer FROM rank_event_outcome_receipts WHERE rank_event_id='${event}') receipts,
              (SELECT count(*)::integer FROM discovery_place_saves WHERE user_id='${viewer}' AND place_id='${place}') saves,
              (SELECT saved_count FROM discovery_places WHERE id='${place}') total
            FROM rank_events WHERE id='${event}'`)).rows[0];
          const saved = Number(allowed && name === 'bookmark'), moved = allowed && name === 'credit';
          assert.deepEqual(actual, {
            seen: name === 'credit' || (allowed && name === 'visible'), outcome: moved ? 'trip_add' : 'impression',
            keyed: moved, receipts: Number(moved), saves: saved, total: saved,
          }, label);
          if (moved) history++;
          assert.equal((await holder.query('SELECT count(*)::integer total FROM rank_event_outcome_receipts WHERE user_id=$1', [viewer])).rows[0].total, history, label);
          t.diagnostic(label + ' waited, decision and durable state verified');
        }
      }
    }
  } finally {
    await holder.query('ROLLBACK').catch(() => {});
    await Promise.all([holder.end(), waiting.end()]);
    exec(`DELETE FROM rank_events WHERE user_id='${viewer}' AND item_id='${place}'; DELETE FROM discovery_places WHERE id='${place}';`);
    deleteUser(viewer);
    deleteUser(author);
  }
});

// Exercise the checked-in rollback and reinstall on the replayed chain. Never
// commit the DDL or let a successful reinstall mask drift in the initial state.
it('4355 preserves bookmarks and restores exact functions and grants after a paused rollback', {skip: !HAVE_DB}, async () => {
  const db = new Client({connectionString: pressedPostgresServer(currentDatabaseUrl()).toString()});
  const body = (path: string) => {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8').trim();
    assert.ok(text.startsWith('BEGIN;') && text.endsWith('COMMIT;'));
    const inner = text.slice('BEGIN;'.length, -'COMMIT;'.length);
    assert.doesNotMatch(inner, /^\s*(?:COMMIT|ROLLBACK|BEGIN)\s*;/im);
    return inner;
  };
  const down = body('../../../../../db/rollback/2026-12-17-4355-discovery-community-writes-rollback.sql');
  const up = body('../../migrations/4355_discovery_community_writes.sql');
  const catalog = async () => {
    const functions = (await db.query(`
      SELECT p.proname, p.prosecdef, p.proconfig, pg_get_functiondef(p.oid) AS definition,
        has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
        has_function_privilege('authenticated',p.oid,'EXECUTE') AS signed_in,
        has_function_privilege('service_role',p.oid,'EXECUTE') AS service
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN
        ('discovery_community_write_guard','discovery_exclusion_write','discovery_save_community_place')
      ORDER BY p.proname`)).rows;
    const triggers = (await db.query(`
      SELECT tgname, tgenabled, pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgrelid IN ('public.blocks'::regclass,'public.user_mutes'::regclass,
        'public.discovery_place_saves'::regclass,'public.rank_events'::regclass)
        AND tgname IN ('discovery_community_rank_write','discovery_community_bookmark_write',
          'discovery_block_write','discovery_mute_write') ORDER BY tgname`)).rows;
    return {functions, triggers};
  };
  const viewer = seedUser('disc_restore'), author = seedUser('disc_author'), place = randomUUID();
  const receipt = async () => {
    const result = await db.query(`SELECT p.saved_count::integer AS total FROM public.discovery_places p
      JOIN public.discovery_place_saves s ON s.place_id=p.id WHERE p.id=$1 AND s.user_id=$2`, [place,viewer]);
    assert.deepEqual(result.rows, [{total: 1}]);
  };
  try {
    await db.connect();
    await db.query("BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'");
    const original = await catalog();
    assert.deepEqual(original.functions.map(f => [f.proname,f.prosecdef,f.anon,f.signed_in,f.service]), [
      ['discovery_community_write_guard',true,false,false,false],
      ['discovery_exclusion_write',false,false,false,false],
      ['discovery_save_community_place',false,false,false,true],
    ]);
    for (const f of original.functions) assert.deepEqual(f.proconfig, ['search_path=pg_catalog']);
    assert.equal(original.triggers.length, 4);
    for (const t of original.triggers) assert.equal(t.tgenabled, 'O');
    await db.query(`INSERT INTO public.discovery_places(id,city,name,place_type,submitted_by)
      VALUES($1,'Fixture','Restore','traveler_pick',$2)`, [place,author]);
    const save = async () => {
      await db.query('SET LOCAL ROLE service_role');
      await db.query('SELECT public.discovery_save_community_place($1,$2)', [viewer,place]);
      await db.query('RESET ROLE');
      await receipt();
    };
    await save();
    await db.query("SET LOCAL rumazi.discovery_writers_paused='off'; SAVEPOINT unpaused");
    await assert.rejects(db.query(down), /Drain Discovery writers/);
    await db.query('ROLLBACK TO SAVEPOINT unpaused');
    assert.deepEqual(await catalog(), original);
    await db.query("SET LOCAL rumazi.discovery_writers_paused='on'");
    await db.query(down);
    assert.deepEqual(await catalog(), {functions: [], triggers: []});
    await receipt();
    await db.query(up);
    assert.deepEqual(await catalog(), original);
    await save();
  } finally {
    try { await db.query('ROLLBACK'); }
    finally { await db.end(); deleteUser(viewer); deleteUser(author); }
  }
});

import {once} from 'node:events';
it('a private Compass bookmark survives refused credit, and only the exact visible pick earns a saved outcome', {skip:!HAVE_DB}, async()=>{
  const {openPressedLayoverDb}=await import('./pressedLayoverDb.js');
  const {default:express}=await import('express');
  const {_setTestClient}=await import('../../lib/http.js');
  const {default:collections}=await import('../../routes/collections.js');
  const {default:outcomes}=await import('../../routes/compassOutcomes.js');
  const db=await openPressedLayoverDb();
  const app=express();
  app.use(express.json());
  app.use((req,_res,next)=>{Object.assign(req,{log:{warn(){},error(){},debug(){},info(){}}});next();});
  app.use('/api',collections,outcomes);
  const server=app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const address=server.address();
    assert.ok(address && typeof address==='object');
    const viewer=await db.seedUser('pick');
    const item=randomUUID(), visible=randomUUID(), unseen=randomUUID();
    _setTestClient(db.client,true);
    await db.exec(`INSERT INTO public.compass_served_recommendations(user_id,item_id,recommendation_id,explanation_key,item_type)
      VALUES ('${viewer.id}','${item}','${visible}','fixture','place'),('${viewer.id}','${item}','${unseen}','fixture','place')`);
    const post=async(path:string,body:object)=>{
      const response=await fetch('http://127.0.0.1:'+address.port+'/api/'+path,{method:'POST',
        headers:{authorization:'Bearer '+viewer.token,'content-type':'application/json'},body:JSON.stringify(body)});
      const result=await response.json() as {saved?:boolean; recorded?:boolean; reason?:string; revoked?:boolean};
      assert.equal(response.status,200,JSON.stringify(result));
      return result;
    };
    const credit=(recommendationId?:string,itemId=item)=>post('compass/outcomes',{itemId,recommendationId,stage:'saved'});
    const bookmarks=()=>db.query(`SELECT i.* FROM public.collection_items i JOIN public.collections c ON c.id=i.collection_id
      WHERE c.owner_id='${viewer.id}' AND i.entity_type='place' AND i.entity_id='${item}'`);
    const scored=()=>db.query(`SELECT item_id,recommendation_id,stage FROM public.compass_outcome_events WHERE user_id='${viewer.id}'`);
    assert.equal((await post('saves',{entity_type:'place',entity_id:item})).saved,true);
    const saved=await bookmarks();
    assert.equal(saved.length,1);
    assert.deepEqual(await scored(),[]);
    assert.equal((await credit(unseen)).recorded,false);
    await db.exec(`SELECT public.compass_note_visible('${viewer.id}','${item}','${visible}')`);
    assert.equal((await credit()).recorded,false);
    assert.equal((await credit(visible,randomUUID())).recorded,false);
    assert.equal((await credit(unseen)).recorded,false);
    assert.deepEqual(await scored(),[]);
    assert.equal((await credit(visible)).recorded,true);
    assert.equal((await credit(visible)).reason,'duplicate');
    assert.deepEqual(await scored(),[{item_id:item,recommendation_id:visible,stage:'saved'}]);
    assert.deepEqual(await bookmarks(),saved);
    const prior=process.env.COMPASS_ATOMIC_OUTCOMES;
    try {
      process.env.COMPASS_ATOMIC_OUTCOMES='1';
      const revoke=(id:string)=>post('compass/recommendations/'+id+'/revoke',{reason:'user_withdrawn'});
      // No command installed yet. The legacy outcome must survive a failed withdrawal.
      assert.equal((await revoke(visible)).reason,'error');
      assert.equal((await scored()).length,1);
      await db.exec(readFileSync(new URL('./fixtures/compassOutcomeProposal.sql',import.meta.url),'utf8'));
      assert.deepEqual(await revoke(visible),{revoked:true,recommendationId:visible,outcomesRemoved:1,weightsReversed:{}});
      assert.equal((await credit(visible)).reason,'revoked');
      assert.deepEqual(await scored(),[]);
      await db.exec(`UPDATE public.compass_served_recommendations SET ranking_factors='{"compassMatch":90}'
        WHERE recommendation_id='${unseen}';
        SELECT public.compass_note_visible('${viewer.id}','${item}','${unseen}')`);
      assert.deepEqual(await credit(unseen),{recorded:true,recommendationId:unseen,predictedMatch:90,
        realizedScore:35,fitDelta:-55,weightAdjusted:true});
      assert.equal((await credit(unseen)).reason,'duplicate');
      assert.deepEqual(await revoke(unseen),{revoked:true,recommendationId:unseen,outcomesRemoved:1,weightsReversed:{place:1}});
      assert.equal((await revoke(unseen)).reason,'already_revoked');
      assert.deepEqual(await scored(),[]);
      assert.deepEqual(await bookmarks(),saved);
      // Compare every stage independently and as a chain. "liked" after "stayed"
      // must keep the higher prior score. Leave the chain for an older worker.
      const {OUTCOME_STAGES,STAGE_VALUE_POINTS,STAGE_FIT_VALUE,computeRealizedScore,computeFitDelta,FIT_DELTA_THRESHOLD}
        =await import('../../compass/CompassOutcomeEngine.js');
      const chain=randomUUID();
      const stages: (typeof OUTCOME_STAGES)[number][]=[];
      const seed=async (id:string)=>db.exec(`INSERT INTO public.compass_served_recommendations
        (user_id,item_id,recommendation_id,explanation_key,item_type,first_visible_at,ranking_factors)
        VALUES('${viewer.id}','${item}','${id}','fixture','place',now(),'{"compassMatch":55}')`);
      await seed(chain);
      for(const stage of OUTCOME_STAGES) {
        const single=randomUUID();
        await seed(single);
        stages.push(stage);
        for(const [id,realized] of [[single,STAGE_FIT_VALUE[stage]],[chain,computeRealizedScore(stages)]] as const) {
          const delta=computeFitDelta(55,realized)!;
          const adjust=Math.abs(delta)>=FIT_DELTA_THRESHOLD;
          assert.deepEqual(await post('compass/outcomes',{recommendationId:id,itemId:item,stage}),{
            recorded:true,recommendationId:id,predictedMatch:55,realizedScore:realized,fitDelta:delta,weightAdjusted:adjust,
          });
          const rows=await db.query(`SELECT stage_value::int AS points,weight_nudge::int AS step,source
            FROM public.compass_outcome_events WHERE recommendation_id='${id}' AND stage='${stage}'`);
          assert.deepEqual(rows,[{points:STAGE_VALUE_POINTS[stage],step:adjust?Math.sign(delta):null,source:'client'}]);
        }
        assert.equal((await revoke(single)).revoked,true);
      }
      assert.equal((await scored()).length,OUTCOME_STAGES.length);
      const weights=()=>db.query(`SELECT category_weights->'place' AS weight FROM public.compass_user_preferences WHERE user_id='${viewer.id}'`);
      assert.deepEqual(await weights(),[{weight:3}]);
      delete process.env.COMPASS_ATOMIC_OUTCOMES;
      await db.exec('DROP FUNCTION public.compass_outcome_transition(uuid,text,text,text,text,text)');
      assert.deepEqual(await revoke(chain),{revoked:true,recommendationId:chain,outcomesRemoved:8,weightsReversed:{place:-3}});
      assert.deepEqual(await weights(),[{weight:0}]);
      assert.deepEqual(await scored(),[]);
      assert.deepEqual(await bookmarks(),saved);
    } finally {
      if(prior===undefined) delete process.env.COMPASS_ATOMIC_OUTCOMES;
      else process.env.COMPASS_ATOMIC_OUTCOMES=prior;
    }
    assert.deepEqual(db.bridge.unmodelled,[]);
  } finally {
    _setTestClient(null,false);
    server.closeAllConnections();
    await new Promise<void>(done=>server.close(()=>done()));
    await db.close();
  }
});

import {bookingOwnerWorld, type Session} from './bookingOwnerWorld.ts';

it('Compass outcome proposal serializes withdrawal and save in both orders, including rollback', {skip:!HAVE_DB},async()=>{
  const world=await bookingOwnerWorld('compass_credit');
  try {
    await world.script(readFileSync(new URL('./fixtures/compassOutcomeProposal.sql',import.meta.url),'utf8'));
    const signature='public.compass_outcome_transition(uuid,text,text,text,text,text)';
    for(const role of ['anon','authenticated','service_role']) {
      assert.equal(await world.root.one("SELECT has_function_privilege($1::name,$2::text,'EXECUTE')",[role,signature]),role==='service_role');
    }
    const first=await world.session(),second=await world.session();
    await second.all("SET statement_timeout='15s'");
    for(const order of ['withdraw','save','rollback withdrawal','rollback save','duplicate']) {
      const actor=seedUser('compass_credit'),item=randomUUID(),rec=randomUUID();
      await world.root.all(`INSERT INTO public.compass_served_recommendations
        (user_id,item_id,recommendation_id,explanation_key,item_type,ranking_factors)
        VALUES($1,$2,$3,'fixture','place','{"compassMatch":90}')`,[actor,item,rec]);
      await world.root.all(`INSERT INTO public.compass_user_preferences(user_id,category_weights)
        VALUES($1,'{"place":-9.5,"music":4}') ON CONFLICT(user_id) DO UPDATE SET category_weights=excluded.category_weights`,[actor]);
      const run=(session:Session,withdraw:boolean,id=item,user=actor)=>session.rpc('compass_outcome_transition',{
        p_user:user,p_rec:rec,p_item:id,p_stage:withdraw?null:'saved',
        p_reason:withdraw?'user_withdrawn':null,p_source:withdraw?null:'client',
      });
      assert.equal((await run(first,false)).state,'no_recommendation');
      assert.equal(await first.one('SELECT public.compass_note_visible($1,$2,$3)',[actor,item,rec]),true);
      assert.equal((await run(first,false,randomUUID())).state,'no_recommendation');
      assert.equal((await run(first,true,item,randomUUID())).state,'no_recommendation');
      const withdrawFirst=order==='withdraw'||order==='rollback withdrawal';
      await first.all('BEGIN');
      const started=await run(first,withdrawFirst);
      if(withdrawFirst) assert.equal(started.state,'withdrawn');
      else assert.deepEqual(started,{state:'recorded',step:-0.5,predicted:90,realized:35,delta:-55});
      const pending=run(second,!withdrawFirst&&order!=='duplicate');
      try {
        await Promise.race([world.waitingOnLock(second.pid),pending.then(()=>assert.fail('second operation ran ahead'))]);
        assert.equal(await world.root.one('SELECT $1::integer=ANY(pg_blocking_pids($2))',[first.pid,second.pid]),true);
      } finally {await first.all(order.startsWith('rollback')?'ROLLBACK':'COMMIT');}
      const result=await pending;
      if(order==='save') assert.deepEqual(result,{state:'withdrawn',removed:1,reversal:{place:0.5}});
      if(order==='rollback save') assert.deepEqual(result,{state:'withdrawn',removed:0,reversal:{}});
      if(order==='withdraw') assert.equal(result.state,'revoked');
      if(order==='duplicate') assert.equal(result.state,'duplicate');
      if(order==='rollback withdrawal') assert.equal(result.state,'recorded');
      const kept=order==='rollback withdrawal'||order==='duplicate';
      const weights=()=>world.root.one('SELECT category_weights FROM public.compass_user_preferences WHERE user_id=$1',[actor]);
      const count=()=>world.root.one('SELECT count(*)::integer FROM public.compass_outcome_events WHERE user_id=$1',[actor]);
      assert.equal(await count(),kept?1:0);
      assert.deepEqual(await weights(),{place:kept?-10:-9.5,music:4});
      if(kept) assert.equal((await run(first,true)).removed,1);
      assert.equal((await run(first,true)).state,'revoked');
      assert.equal((await run(first,false)).state,'revoked');
      assert.equal(await count(),0);
      assert.deepEqual(await weights(),{place:-9.5,music:4});
    }
  } finally {await world.close();}
});
