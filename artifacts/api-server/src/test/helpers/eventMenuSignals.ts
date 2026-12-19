import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PGlite } from '@electric-sql/pglite';
import { discoveryMenuOwnerSchema,eventMenuOwnerSchema,installMenuSources } from './eventMenuOwnerSchema.js';
import { openRaceFixture,raceDatabaseConfigured } from './nativeTrailFixture.js';
import { _setTestServiceClient } from '../../lib/supabase.js';
import { commitSourceReview } from '../../lib/masterRanking/publish.js';
import { createDiscoveryMenuShadow } from '../../lib/masterRanking/reader.js';
import { compareEventMenu, type Snapshot } from '../../lib/masterRanking/shadow.js';

const id=(n:number)=>'f1100000-1000-4000-8000-'+String(n).padStart(12,'0');
const admin=id(1),host=id(2),viewer=id(3),device=id(4),trip=id(5),event=id(6),origin=id(7),place=id(8);
const migration=(name:string)=>readFileSync(new URL('../../migrations/'+name+'.sql',import.meta.url),'utf8');
type Signal={exposures:number;successes:number;trend_bp:number};
export async function verifyQualifiedSignals() {
  const db=raceDatabaseConfigured()?await openRaceFixture():new PGlite();
  const value=async<T=unknown>(sql:string,params:unknown[]=[])=>{
    const result=await db.query<{v:T}>('SELECT '+sql+' AS v',params);
    return result.rows[0]!.v;
  };
  try {
    await db.exec(eventMenuOwnerSchema+discoveryMenuOwnerSchema);
    await installMenuSources(db,migration);
    for(const file of ['4260_event_menu_owner_read','4261_event_menu_publication','4262_event_menu_session_editor',
      '4263_event_menu_legacy_evidence','4264_event_menu_owner_workflows','4265_shadow_discovery_catalog',
      '4288_discovery_reviewed_creators','4336_event_menu_audience']) await db.exec(migration(file));
    const base=Number(await value('floor(extract(epoch FROM clock_timestamp()))::int'));
    const stamp=new Date((base-100)*1000).toISOString();
    await db.exec(`
      INSERT INTO profiles(id,role) VALUES ('${admin}','admin'),('${viewer}','user'),('${host}','user');
      INSERT INTO trips VALUES ('${trip}','Tokyo');
      INSERT INTO trip_members VALUES ('${trip}','${viewer}','accepted','member');
      INSERT INTO places(id,name,city,status) VALUES ('${origin}','Station','Tokyo','active'),('${place}','Park','Tokyo','active');
      INSERT INTO events VALUES ('${event}','${host}','${stamp}','Tokyo',to_timestamp(${base+600}),to_timestamp(${base+1200}),
        'open',false,'public','free',100,0);
      INSERT INTO compass_settings VALUES ('${viewer}',true);
      INSERT INTO event_menu_evidence_actors VALUES ('${viewer}',true);
      INSERT INTO event_menu_legacy_responses VALUES ('${id(9)}','${viewer}','${device}','${id(9)}','pulse',NULL,'Tokyo',
         ARRAY['${event}'::uuid], now()-interval '1 hour',now()+interval '1 hour',true,NULL);
      INSERT INTO event_menu_legacy_actions VALUES ('${id(9)}','${event}','visible_impression',now(),NULL);
    `);
    await db.exec(migration('4341_event_menu_qualified_signals'));
    await db.exec('GRANT UPDATE ON events TO service_role; SET ROLE service_role');
    assert.equal(await value('(SELECT received_at IS NULL FROM event_menu_legacy_actions)'),true);
    assert.equal(await value('(SELECT community_id IS NULL FROM event_menu_evidence_actors)'),true);
    let rpcCalls=0;
    _setTestServiceClient({rpc:async(fn:string,args:Record<string,unknown>)=>{
      rpcCalls++;
      if(fn==='publish_menu_creator_review') return {data:await value('publish_menu_creator_review($1,$2,$3,$4,$5)',
        [args.p_actor,args.p_kind,args.p_object,args.p_command,JSON.stringify(args.p)]),error:null};
      if(fn==='publish_event_menu')return {data:await value('publish_event_menu($1,$2,$3,$4,$5)',
        [args.p_kind,args.p_actor,args.p_device,args.p_command,JSON.stringify(args.p)]),error:null};
      assert.equal(fn,'read_discovery_menu_shadow');
      return {data:await value('read_discovery_menu_shadow($1,$2,$3,$4,$5,$6)',
        [args.p_viewer,args.p_device,args.p_surface,args.p_trip,args.p_city,args.p_now]),error:null};
    }} as unknown as SupabaseClient);
    const terms={command:id(10),observed_s:base-10,until_s:base+3600,event_revision:stamp,receipt:'reviewed-local',
      place,revision:1,safety:'PASS',categories:['food'],quality_bp:8000,requirements:[],quote:null};
    const local={...terms,reviewed_creator:host,evidence_source:'qualified_actions'};
    const review=async(payload:object,expected:number,actor=admin)=>{
      let status=200,body:{status?:string}={};
      const res={status(n:number){status=n;return this;},json(result:object){body=result;}};
      await commitSourceReview(res as unknown as Response,actor,event,payload);
      assert.equal(status,expected,JSON.stringify(body));
      return body.status;
    };
    await review({...local,exposures:1,successes:1,trend_bp:10000},400);
    assert.equal(rpcCalls,0);
    assert.equal(await review(local,200),'published');
    assert.equal(await review(local,200),'replayed');
    await review({...terms,trend_bp:0,exposures:0,successes:0},409);
    const signals=(clock:number,horizon=604800)=>value<Signal>(
      "(SELECT to_jsonb(s)-'event_id' FROM event_menu_qualified_signals(ARRAY[$1::uuid],$2,$3) s)",[event,clock,horizon]);
    assert.deepEqual(await signals(base),{exposures:0,successes:0,trend_bp:0});
    await review({...local,command:id(11),revision:2},403,viewer);
    assert.equal(await value("publish_event_menu('source',$1,NULL,$2,$3)",[admin,id(11),
      JSON.stringify({...local,event,revision:2,exposures:0})]),'invalid');
    assert.equal(await value(`(SELECT bool_or(has_function_privilege(r,'event_menu_qualified_signals(uuid[],bigint,bigint)','EXECUTE')
      OR has_function_privilege(r,'event_menu_stamp_evidence()','EXECUTE') OR
      has_column_privilege(r,'event_menu_evidence_actors','community_id','SELECT') OR
      has_column_privilege(r,'event_menu_legacy_actions','received_at','SELECT'))
      FROM unnest(ARRAY['anon','authenticated']) r)`),false);
    // Reviewers cannot enroll accounts through source publication.
    await review({...local,command:id(11),community_id:id(301)},400);
    const now=base+260, horizon=120;
    const script:object[]=[];
    const menus:object[]=[];
    const cohort=new Map<number,number>();
    const add=async(member:number,group:number,surface:'pulse'|'trip_planning',visible:number,
      actions:{kind:'save'|'trip_add'|'hide';offset:number;lag?:number}[]=[])=>{
      const actor=id(100+member),community=id(300+group);
      if (!cohort.has(member)) {
        await db.exec(`RESET ROLE;
          INSERT INTO profiles(id) VALUES ('${actor}');
          INSERT INTO trip_members VALUES ('${trip}','${actor}','accepted','member');
          SET ROLE service_role;
          INSERT INTO event_menu_evidence_actors(viewer,qualified,community_id,assigned_at)
            VALUES ('${actor}',true,'${community}',to_timestamp(1));`);
        assert.equal(await value('(SELECT assigned_at>to_timestamp(1) FROM event_menu_evidence_actors WHERE viewer=$1)',[actor]),true);
        cohort.set(member,group);
        script.push({register:actor,community,qualified:true});
      }
      assert.equal(cohort.get(member),group);
      const page=await value<{response:string;items:string[]}>("event_menu_legacy_list($1,$2,$3,$4,'Tokyo',ARRAY[$5::uuid])",
        [actor,device,surface,surface==='pulse'?null:trip,event]);
      assert.deepEqual(page.items,[event]);
      const receipt=page.response;
      const issue=Number(await value('(SELECT floor(extract(epoch FROM issued)) FROM event_menu_legacy_responses WHERE id=$1)',[receipt]));
      script.push({receipt,actor,surface,device,issued:issue,expires:issue+300});
      for (const row of [{kind:'visible_impression',offset:visible,lag:0},...actions]) {
        const args=[actor,device,receipt,event,row.kind,row.kind==='trip_add'?trip:null,row.kind==='trip_add'?id(500+member):null];
        const action='event_menu_legacy_action($1,$2,$3,$4,$5,$6,$7,NULL)';
        assert.equal(await value(action,args),'accepted');
        const readReceipt='(SELECT received_at::text FROM event_menu_legacy_actions WHERE response=$1 AND kind=$2)';
        const stamp=await value(readReceipt,[receipt,row.kind]);
        assert.ok(stamp);
        assert.equal(await value(action,args),'replayed');
        assert.equal(await value(readReceipt,[receipt,row.kind]),stamp);
      }
      // Only the disposable fixture owner places the accepted records at
      // exact seconds, after checking server stamping and duplicate delivery.
      await db.exec('RESET ROLE');
      for(const row of [{kind:'visible_impression',offset:visible,lag:0},...actions]) {
        const occurred=now+row.offset,received=occurred+(row.lag??0);
        assert.ok(occurred>=issue && occurred<issue+300);
        await db.query('UPDATE event_menu_legacy_actions SET occurred=to_timestamp($1),received_at=to_timestamp($2) WHERE response=$3 AND kind=$4',
          [occurred,received,receipt,row.kind]);
        script.push({receipt,actor,device,kind:row.kind,occurred,received});
      }
      await db.exec('SET ROLE service_role');
    };
    const checkpoint=async(label:string,n:number,s:number,when=now,period=horizon)=>{
      const actual=await signals(when,period);
      assert.deepEqual(Object.keys(actual).sort(),['exposures','successes','trend_bp']);
      assert.deepEqual([actual.exposures,actual.successes],[n,s],label);
      script.push({label,when,period,actual});
      return actual.trend_bp;
    };
    await checkpoint('no inferred history',0,0);
    await add(1,1,'pulse',-35,[{kind:'save',offset:-30},{kind:'trip_add',offset:-29}]);
    await add(1,1,'trip_planning',-12,[{kind:'save',offset:-9}]);
    assert.equal(await checkpoint('same person twice across surfaces',1,1),0);
    await add(2,1,'pulse',-14,[{kind:'save',offset:-10}]);
    await add(3,1,'trip_planning',-12,[{kind:'trip_add',offset:-8}]);
    assert.equal(await checkpoint('one community',3,3),0);
    await add(4,2,'pulse',-11,[{kind:'save',offset:-9}]);
    assert.equal(await checkpoint('two communities',4,4),0);
    await add(5,3,'trip_planning',-60,[{kind:'save',offset:-35,lag:35}]);
    assert.equal(await checkpoint('one second before late receipt',5,4,now-1),0);
    const three=await checkpoint('third community at first receipt',5,5);
    assert.ok(three>0);
    await add(1,1,'pulse',-2,[{kind:'save',offset:-1}]);
    assert.equal(await checkpoint('repetition does not refresh first success',5,5),three);
    await add(6,4,'pulse',-61,[{kind:'save',offset:-60}]);
    await checkpoint('cross-split save counts in full window only',6,6);
    await add(7,5,'pulse',-120);
    await add(8,6,'trip_planning',-121,[{kind:'save',offset:-120}]);
    await checkpoint('oldest second and earlier impression',7,6);
    await add(9,4,'pulse',-22,[{kind:'hide',offset:-16}]);
    await checkpoint('private hide never counts as success',8,6);
    await add(10,5,'pulse',-1,[{kind:'save',offset:0}]);
    await checkpoint('one second horizon',1,1,now,1);
    await checkpoint('odd horizon',10,8,now,121);
    const breadth=await checkpoint('breadth and unequal windows',9,7);
    assert.ok(breadth>0);
    await db.exec(`UPDATE event_menu_evidence_actors SET qualified=false WHERE viewer='${id(105)}'`);
    script.push({register:id(105),community:id(303),qualified:false});
    await checkpoint('current disqualification',8,6);
    await assert.rejects(db.exec(`UPDATE event_menu_evidence_actors SET community_id='${id(311)}' WHERE viewer='${id(105)}'`),/immutable/);
    await db.exec(`UPDATE event_menu_evidence_actors SET qualified=true WHERE viewer='${id(105)}'`);
    script.push({register:id(105),community:id(303),qualified:true});
    assert.equal(await checkpoint('restored original community',9,7),breadth);
    const expected=await signals(now);
    await checkpoint('seven day clock',10,8,now,604800);
    for(const [i,surface] of (['pulse','trip_planning'] as const).entries()) {
      const context=id(50+i),plan=id(52+i),from=id(54+i),to=id(56+i),out=id(58+i),back=id(60+i);
      const target=surface==='pulse'?null:trip;
      const scope={surface,viewerId:viewer,deviceSession:device,tripId:target,city:'Tokyo',eventIds:[event]};
      await db.exec(`RESET ROLE;
        INSERT INTO event_menu_contexts VALUES ('${context}','${id(70+i)}','${device}','${viewer}','${surface}',${target?"'"+target+"'":"NULL"},
          'Tokyo','${origin}',${base},${base+2400},${base-10},${base+2400},900,'USD',2,1,'{"food":5000}','{}','{}','{}');
        INSERT INTO route_plans VALUES ('${plan}','${viewer}',${target?"'"+target+"'":"NULL"},'active',false,'${stamp}');
        INSERT INTO route_stops VALUES ('${from}','${plan}','place','${origin}'),('${to}','${plan}','place','${place}');
        INSERT INTO route_legs VALUES ('${out}','${plan}','${from}','${to}',120,false,'fixture','transit'),
          ('${back}','${plan}','${to}','${from}',180,false,'fixture','transit');
        INSERT INTO event_menu_route_terms VALUES ('${context}','${place}','${out}','${back}','fixture','fixture','transit','transit',
          '${stamp}',120,180,100,'USD',2,${base-10},${base+3600},'reviewed-fare');
        SET ROLE service_role;`);
      const calls:number=rpcCalls;
      let observed=false;
      let snapshot:Snapshot|undefined;
      const reader=createDiscoveryMenuShadow((answer,diagnostic)=>{
        assert.equal(answer.status,'ranked',JSON.stringify(diagnostic));
        assert.equal(diagnostic?.served,false);
        if (answer.status==='ranked') {
          assert.equal(answer.menu.result.items[0]?.candidate_id,event);
          assert.equal(answer.menu.result.items[0]?.features.trend,expected.trend_bp);
          observed=true;
          menus.push({surface,snapshot,menu:answer.menu.result});
        }
      },()=>now);
      const read=reader.read;
      reader.read=async s=>{
        snapshot=await read(s)??undefined;
        return snapshot??null;
      };
      await compareEventMenu(reader,scope,'unchanged-legacy-response');
      assert.ok(observed);
      assert.equal(rpcCalls-calls,2,'one owner snapshot and one recheck');
      assert.deepEqual((snapshot?.candidates[0] as {evidence?:Signal})?.evidence,expected);
      assert.equal(snapshot?.reviewed_creators?.[event],host);
      assert.doesNotMatch(JSON.stringify(snapshot),/community_id|received_at|assigned_at/);
      for (const actor of cohort.keys()) assert.ok(!JSON.stringify(snapshot).includes(id(100+actor)));

      let reads=0;
      reader.read=async s=>{
        if(++reads===2) await db.exec(`UPDATE event_menu_evidence_actors SET qualified=false WHERE viewer='${id(105)}'`);
        return read(s);
      };
      reader.observe=answer=>{assert.deepEqual(answer,{status:'unavailable',reason:'FRESH_RANKING_REQUIRED'});};
      await compareEventMenu(reader,scope);
      assert.equal(reads,2);
      await db.exec(`UPDATE event_menu_evidence_actors SET qualified=true WHERE viewer='${id(105)}'`);
    }
    const output=process.env.EVENT_MENU_SIGNAL_EXPORT;
    if(output)writeFileSync(output,JSON.stringify({event,now,script,menus})+'\n');

    const readMenu=async (surface:'pulse'|'trip_planning',limit=128)=>value<{candidates:{candidate_id:string;evidence:Signal}[]}>(
      'read_discovery_menu_shadow($1,$2,$3,$4,$5,$6,$7,256)',[viewer,device,surface,surface==='pulse'?null:trip,'Tokyo',now,limit]);
    const control=async (operation:'rollback'|'resume')=>{
      const file=new URL('../../../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-'+operation+'.sql',import.meta.url);
      await db.exec('RESET ROLE');
      await db.exec(readFileSync(file,'utf8'));
      await db.exec('SET ROLE service_role');
    };
    const before=await readMenu('pulse');
    await control('rollback');
    await assert.rejects(signals(now),/permission denied/);
    await assert.rejects(readMenu('pulse'),/permission denied/);
    await review({...local,command:id(55),revision:2},400);
    const during=await value<{items:string[]}>("event_menu_legacy_list($1,$2,'pulse',NULL,'Tokyo',ARRAY[$3::uuid])",[viewer,device,event]);
    assert.deepEqual(during.items,[event]);
    await control('resume');
    assert.deepEqual(await readMenu('pulse'),before);
    // Current account and audience changes withhold only affected actors.
    const checkExclusion=async(statement:string)=>{
      await db.exec('BEGIN; RESET ROLE; '+statement+'; SET ROLE service_role');
      try {assert.equal((await signals(now)).exposures,9);}
      finally {await db.exec('ROLLBACK');}
    };
    await checkExclusion(`UPDATE profiles SET account_status='disabled' WHERE id='${id(105)}'`);
    await checkExclusion(`INSERT INTO blocks VALUES ('${host}','${id(105)}')`);
    await checkExclusion(`UPDATE trip_members SET permissions='{"access":"retained_record_only"}' WHERE user_id='${id(105)}'`);
    await checkExclusion(`INSERT INTO event_roles VALUES ('${event}','${id(105)}','banned')`);
    await checkExclusion(`INSERT INTO user_account_states VALUES ('${id(105)}','suspended',NULL)`);
    // 256 lower IDs push the event into the second batch. Its twentieth
    // exposure should move the emerging slot to another candidate.
    await db.exec(`BEGIN; RESET ROLE;
      INSERT INTO events SELECT (jsonb_populate_record(e,jsonb_build_object('id',('0'||substr(md5('signal-'||n),2))::uuid))).*
        FROM events e CROSS JOIN generate_series(1,256) n WHERE e.id='${event}';
      INSERT INTO event_menu_source_terms SELECT (jsonb_populate_record(s,jsonb_build_object(
        'event_id',e.id,'quality_bp',5000))).* FROM event_menu_source_terms s CROSS JOIN events e
        WHERE s.event_id='${event}' AND e.id<>'${event}';
      SET ROLE service_role;`);
    try {
      for(let n=11;n<=19;n++)await add(n,4,'pulse',-5);
      assert.equal((await signals(now)).exposures,19);
      for(const s of ['pulse','trip_planning'] as const)assert.deepEqual((await readMenu(s,1)).candidates.map(c=>c.candidate_id),[event]);
      await add(20,4,'pulse',-4);
      // Optional local query-plan comparison. Run only on a disposable
      // native fixture. The surrounding catalog rollback removes the load.
      if (process.env.EVENT_MENU_SIGNAL_PLANS && raceDatabaseConfigured()) {
        const plans:Record<string,unknown>={};
        const sql=await value<string>("(SELECT prosrc FROM pg_proc WHERE oid='event_menu_qualified_signals(uuid[],bigint,bigint)'::regprocedure)");
        const explain='EXPLAIN (ANALYZE,BUFFERS,TIMING OFF,FORMAT JSON) '+
          sql.replaceAll('p_events','$1::uuid[]').replaceAll('p_now','$2::bigint').replaceAll('p_horizon','$3::bigint');
        const index='event_menu_action_window';
        await db.exec(`RESET ROLE; DROP INDEX IF EXISTS ${index};
          INSERT INTO event_menu_legacy_responses
          SELECT md5('extra-'||n)::uuid,r.viewer,r.device,r.session_id,r.surface,r.trip,r.city,
            ARRAY[e.id],r.issued,r.expires,r.qualified_at_issue,r.source_bindings
          FROM generate_series(1,40000) n JOIN events e ON e.id=('0'||substr(md5('signal-'||(n%256+1)),2))::uuid CROSS JOIN (SELECT * FROM event_menu_legacy_responses WHERE viewer='${id(101)}' LIMIT 1) r;
          ANALYZE event_menu_legacy_responses;`);
        const costs: Record<string,number>={};
        for (const mode of ['before','after']) {
          await db.exec('CLUSTER event_menu_legacy_actions USING event_menu_legacy_actions_pkey');
          if(mode==='after')await db.exec("CREATE INDEX event_menu_action_window ON event_menu_legacy_actions(event,occurred) WHERE kind IN ('visible_impression','save','trip_add') AND received_at IS NOT NULL");
          const write=await db.query<{ 'QUERY PLAN':{'Execution Time':number}[] }>(`EXPLAIN (ANALYZE,TIMING OFF,FORMAT JSON)
            INSERT INTO event_menu_legacy_actions SELECT r.id,r.items[1],'visible_impression',r.issued,NULL FROM event_menu_legacy_responses r
            WHERE r.items[1]<>'${event}'`);
          costs[mode]=write.rows[0]!['QUERY PLAN'][0]!['Execution Time'];
          await db.exec('ANALYZE event_menu_legacy_actions; SET ROLE service_role');
          const times:number[]=[];
          for(let trial=0;trial<8;trial++){
            const result=await db.query<{ 'QUERY PLAN':{'Execution Time':number}[] }>(explain,[[event],now,604800]);
            const measured=result.rows[0]!['QUERY PLAN'][0]!;
            if(trial===7)plans[mode]=measured;
            if(trial>0)times.push(measured['Execution Time']);
          }
          plans[mode+'Ms']=times;
          await db.exec('RESET ROLE');
          if (mode==='before') await db.exec(`DELETE FROM event_menu_legacy_actions WHERE event<>'${event}'`);
        }
        plans.insertMs=costs;
        writeFileSync(process.env.EVENT_MENU_SIGNAL_PLANS,JSON.stringify(plans,null,2)+'\n');
        await db.exec('SET ROLE service_role');
      }
      for(const s of ['pulse','trip_planning'] as const) {
        const list=(await readMenu(s,1)).candidates;
        assert.equal(list.length,2);
        assert.equal(list[0]?.candidate_id,event);
        assert.equal(list[0]?.evidence.exposures,20);
        assert.equal(list[1]?.evidence.exposures,0);
      }
    } finally {await db.exec('ROLLBACK');}
    // Switching owner never stacks or restores credit from another revision.
    const manual={...terms,revision:2,command:id(90),exposures:71,successes:40,trend_bp:420};
    assert.equal(await review(manual,200),'published');
    assert.deepEqual((await readMenu('pulse')).candidates[0]!.evidence,{exposures:71,successes:40,trend_bp:420});
    assert.equal(await review(local,200),'replayed');
    assert.equal((await readMenu('pulse')).candidates[0]!.evidence.exposures,71);
    assert.equal(await review({...local,revision:3,command:id(91)},200),'published');
    assert.deepEqual((await readMenu('trip_planning')).candidates[0]!.evidence,{exposures:0,successes:0,trend_bp:0});
  } finally {_setTestServiceClient(null);await db.close();}
}
