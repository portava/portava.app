import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {it} from 'node:test';
import {setFlag,HAVE_DB,LOCAL_DB_URL,command,kernel,exec,scalar,seedUser,deleteUser} from './localDb.ts';

it('uses accepted succession and exports or copies only selected public place facts', {skip:!HAVE_DB},(t)=>{
  setFlag(t,'trip_kernel_enabled',true);
  const organizer=seedUser('handover_a'), successor=seedUser('handover_b'), stranger=seedUser('handover_c');
  const trip=randomUUID(),place=randomUUID(),soloPlace=randomUUID(),privatePlace=randomUUID();
  function issue(actor:string,type:string,payload:object,version?:number){
    return command({actor_user_id:actor,trip_id:trip,type,payload,expected_trip_version:version??null});
  }
  const change=(actor:string,type:string,payload:object)=>{
    const r=kernel(issue(actor,type,payload));assert.equal(r.ok,true,JSON.stringify(r));return r;
  };
  const ver=()=>Number(scalar(`SELECT version FROM trips WHERE id='${trip}'`));
  const read=(actor:string)=>JSON.parse(scalar(`SELECT trip_continuity_view('${actor}','${trip}',null)`)??'null');
  function snapshot(actor:string,v:number,selected:string[],key:string|null){
    const ids=selected.map(id=>`'${id}'`).join(',');
    return JSON.parse(scalar(`SELECT trip_place_snapshot('${actor}','${trip}',${v},ARRAY[${ids}]::uuid[],${key?"'"+key+"'":'null'})`)!);
  }
  try {
    change(organizer,'CREATE_TRIP',{title:'Original trip',destination_city:'Lisbon',visibility:'private'});
    change(organizer,'INVITE_PARTICIPANT',{user_id:successor});
    change(successor,'ACCEPT_INVITE',{});
    exec(`INSERT INTO places(id,name,normalized_name,city,status) VALUES('${place}','Public museum','public museum','Lisbon','active'),('${soloPlace}','Solo place','solo place','Lisbon','active'),('${privatePlace}','Private place','private place','Lisbon','active')`);
    const item=change(organizer,'ADD_PLAN',{title:'Private annotation',source_type:'place',source_id:place,notes:'private record',location_is_private:false}).result.id;
    const hidden=change(organizer,'ADD_PLAN',{title:'Private appointment',source_type:'manual',location_is_private:true}).result.id;
    const solo=change(organizer,'ADD_PLAN',{title:'Solo appointment',source_type:'place',source_id:soloPlace,plan_scope:'solo',location_is_private:false}).result.id;
    const restricted=change(organizer,'ADD_PLAN',{title:'Just for me',source_type:'place',source_id:privatePlace,privacy_scope:'private',location_is_private:false}).result.id;
    const reservation=randomUUID();
    exec(`INSERT INTO trip_reservations(id,trip_id,user_id,type,title,confirmation_ref) VALUES('${reservation}','${trip}','${organizer}','activity','Private service','customer-history')`);
    const original=scalar(`SELECT to_jsonb(r)::text FROM trip_reservations r WHERE id='${reservation}'`);
    const view=read(organizer);
    assert.deepEqual(view.places.map((row:{item:string})=>row.item),[item]);
    assert.equal(read(stranger),null);
    assert.equal(snapshot(stranger,ver(),[item],null).error,'forbidden');
    assert.equal(snapshot(successor,ver(),[item,hidden],randomUUID()).error,'conflict');
    for(const withheld of [solo,restricted]){
      assert.equal(snapshot(successor,ver(),[withheld],null).error,'conflict');
    }
    const doc=snapshot(successor,ver(),[item],null);
    assert.equal(doc.places[0].name,'Public museum');assert.ok(doc.created_at && doc.timezone);
    assert.deepEqual(Object.keys(doc.places[0]).sort(),['city','name','place','source_updated']);
    const event=randomUUID();
    exec(`INSERT INTO events(id,host_id,title,city,state,starts_at,ends_at) VALUES('${event}','${organizer}','Concert','Lisbon','open',now()+interval '1 day',now()+interval '2 days')`);
    const activity=change(organizer,'ADD_PLAN',{title:'Personal event note',source_type:'event',source_id:event,location_is_private:false}).result.id;
    const exported=snapshot(successor,ver(),[activity],null);
    assert.equal(exported.scope,'selected_public_activities');
    assert.deepEqual(Object.keys(exported.places[0]).sort(),['city','name','source_id','source_type','source_updated']);
    assert.equal(exported.places[0].name,'Concert');
    exec(`INSERT INTO user_account_states(user_id,state) VALUES('${organizer}','suspended')`);
    assert.equal(snapshot(successor,ver(),[activity],null).error,'conflict');
    exec(`DELETE FROM user_account_states WHERE user_id='${organizer}' AND state='suspended'`);
    const copied=snapshot(successor,ver(),[activity],randomUUID());
    assert.ok(copied.trip,JSON.stringify(copied));
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${copied.trip}' AND source_id='${event}' AND source_type='event' AND starts_at IS NULL AND status='tentative' AND notes IS NULL`),'1');
    exec(`UPDATE events SET verified_only=true WHERE id='${event}'`);
    assert.equal(snapshot(successor,ver(),[activity],null).error,'conflict');
    exec(`UPDATE events SET verified_only=false WHERE id='${event}'; INSERT INTO blocks(blocker_id,blocked_id) VALUES('${organizer}','${successor}')`);
    assert.equal(snapshot(successor,ver(),[activity],null).error,'conflict');
    exec(`DELETE FROM blocks WHERE blocker_id='${organizer}' AND blocked_id='${successor}'`);
    const trail=randomUUID();
    exec(`INSERT INTO trails(id,slug,title,created_by,place_scope,lifecycle_status) VALUES('${trail}','${trail}','Riverside','${organizer}','${place}','active')`);
    const trailItem=change(organizer,'ADD_PLAN',{title:'Private annotation',source_type:'trail',source_id:trail,location_is_private:false}).result.id;
    assert.equal(snapshot(successor,ver(),[trailItem],null).places[0].name,'Riverside');
    // Roll back synthetic owner history together with each real kernel copy.
    // The copier is also the original payer. A different actor would conceal
    // an incorrect trip check behind the payer check.
    for (const kind of ['flight','stay','activity','transport','other']) {
      exec(`BEGIN;
        DO $test$
        DECLARE
          person_id uuid:='${successor}'; source_trip uuid:='${trip}'; item_id uuid:='${trailItem}';
          layout_id uuid:=gen_random_uuid(); plan_id uuid:=gen_random_uuid(); context_id uuid:=gen_random_uuid();
          device uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); q uuid:=gen_random_uuid();
          ver uuid:=gen_random_uuid(); cmd uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid();
          book text:=gen_random_uuid()::text; original jsonb; dest uuid; v bigint; t bigint:=extract(epoch from now())::bigint;
          replaced boolean; decision text; terms jsonb; next_req uuid:=gen_random_uuid(); next_quote uuid:=gen_random_uuid();
          next_ver uuid:=gen_random_uuid(); next_book text:=gen_random_uuid()::text; next_terms jsonb;
        BEGIN
          SELECT version INTO v FROM trips WHERE id=source_trip;
          INSERT INTO route_plans(id,owner_user_id) VALUES(plan_id,person_id);
          INSERT INTO event_menu_contexts(id,session_id,device_session,viewer,surface,trip,city,origin,
            starts_s,ends_s,observed_s,until_s,budget_minor,currency,party,menu_size,interests,requirements,seen_ids,hidden_ids)
            VALUES(context_id,gen_random_uuid(),device,person_id,'trip_planning',source_trip,'Lisbon','${place}',
              t+30,t+900,t,t+600,500,'USD',1,1,'{}','{}','{}','{}');
          INSERT INTO trail_itinerary_layouts(id,trail,author_id,trail_updated,places)
            VALUES(layout_id,'${trail}','${organizer}',now(),ARRAY['${place}','${soloPlace}']::uuid[]);
          INSERT INTO trail_itinerary_requests(id,layout,context_id,plan,trip,viewer,attendees,payers,binding)
            VALUES(req,layout_id,context_id,plan_id,source_trip,person_id,ARRAY[person_id],ARRAY[person_id],
              jsonb_build_object('currency','USD','stops',jsonb_build_array(jsonb_build_object('stop',item_id,
                'booking_service',jsonb_build_object('kind','${kind}','issuer','fixture','occurrence',book)))));
          INSERT INTO trail_itinerary_quotes(id,request,legs) VALUES(q,req,'[]');
          INSERT INTO trail_itinerary_versions(id,quote,allocations,generation)
            VALUES(ver,q,jsonb_build_array(jsonb_build_object(person_id::text,150)),1);
          INSERT INTO trail_itinerary_contributions(version,person,revision,attendance_generation,payment_generation)
            VALUES(ver,person_id,2,1,1);
          INSERT INTO trail_itinerary_decisions(version,person,revision,generation,action,quote,currency,amount)
            VALUES(ver,person_id,1,1,'approve_attendance',q,'USD',NULL),(ver,person_id,2,1,'approve_payment',q,'USD',150);
          INSERT INTO trail_service_observations(trip,request,version,quote,stop,issuer,occurrence,booking,receipt)
            VALUES(source_trip,req,ver,q,item_id,'fixture',book,book,'original-service');
          INSERT INTO trail_fare_bookings(issuer,booking,binding,quote_id,line_index,trip_id,invoice)
            VALUES('fixture',book,'{}',q,0,source_trip,'{}');
          INSERT INTO trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,
            booking,native_receipt,material,valid_until)
            VALUES(pay,req,source_trip,ver,q,0,person_id,'fixture',book,'original-service','{"currency":"USD","amount_minor":150}',t+600);
          original:=trail_fare_instruction(person_id,source_trip,req,'history','{}');
          IF original#>>'{instructions,0,id}' IS DISTINCT FROM pay::text THEN RAISE EXCEPTION 'missing source history'; END IF;
          -- Keep the first copy check on the original version. Then repeat it
          -- with both generations present and a different booking and receipt.
          FOREACH replaced IN ARRAY ARRAY[false,true] LOOP
            IF replaced THEN
              UPDATE trail_itinerary_requests SET active=false WHERE id=req;
              INSERT INTO trail_itinerary_requests(id,layout,context_id,plan,trip,viewer,attendees,payers,binding,previous)
                SELECT next_req,r.layout,r.context_id,r.plan,r.trip,r.viewer,r.attendees,r.payers,
                  jsonb_set(r.binding,'{stops,0,booking_service,occurrence}',to_jsonb(next_book)),req
                FROM trail_itinerary_requests r WHERE r.id=req;
              INSERT INTO trail_itinerary_quotes(id,request,legs) VALUES(next_quote,next_req,'[]');
              INSERT INTO trail_itinerary_versions(id,quote,allocations,generation)
                VALUES(next_ver,next_quote,jsonb_build_array(jsonb_build_object(person_id::text,150)),1);
              INSERT INTO trail_service_observations(trip,request,version,quote,stop,issuer,occurrence,booking,receipt)
                VALUES(source_trip,next_req,next_ver,next_quote,item_id,'fixture',next_book,next_book,'replacement-service');
              next_terms:=terms||jsonb_build_object('version',next_ver,'quote',next_quote,'expected',0);
              cmd:=gen_random_uuid();
            END IF;
            dest:=(trip_place_snapshot(person_id,source_trip,v,ARRAY[item_id],cmd)->>'trip')::uuid;
            IF dest IS NULL OR dest=source_trip OR
               trip_place_snapshot(person_id,source_trip,v,ARRAY[item_id],cmd) IS DISTINCT FROM jsonb_build_object('trip',dest,'replayed',true)
               OR NOT EXISTS(SELECT FROM trip_plan_items WHERE trip_id=dest AND source_id='${trail}' AND id<>item_id
                 AND notes IS NULL AND starts_at IS NULL AND status='tentative')
               OR EXISTS(SELECT FROM trail_itinerary_requests WHERE trip=dest)
               OR EXISTS(SELECT FROM trail_service_observations WHERE trip=dest)
               OR EXISTS(SELECT FROM trip_reservations WHERE trip_id=dest)
               OR EXISTS(SELECT FROM trail_fare_bookings WHERE trip_id=dest)
               OR trail_fare_instruction(person_id,dest,NULL,'history','{}')->'instructions' IS DISTINCT FROM '[]'::jsonb
               OR trail_fare_instruction(person_id,dest,req,'withdraw',jsonb_build_object('instruction',pay))->>'error' IS DISTINCT FROM 'forbidden'
            THEN RAISE EXCEPTION 'copy inherited private state for ${kind}'; END IF;
            terms:=jsonb_build_object('version',ver,'quote',q,'generation',1,'expected',2,'amount',150,'currency','USD');
            FOREACH decision IN ARRAY ARRAY['approve_attendance','approve_payment','withdraw_attendance','withdraw_payment'] LOOP
              IF trail_review_action(person_id,device,dest,req,decision,terms)->>'error' IS DISTINCT FROM 'forbidden'
                OR (replaced AND trail_review_action(person_id,device,dest,next_req,decision,next_terms)->>'error' IS DISTINCT FROM 'forbidden')
                THEN RAISE EXCEPTION 'copy inherited % for ${kind}',decision; END IF;
            END LOOP;
          END LOOP;
          IF EXISTS(SELECT FROM trail_itinerary_decisions WHERE version=next_ver)
             OR EXISTS(SELECT FROM trail_itinerary_contributions WHERE version=next_ver)
             OR NOT EXISTS(SELECT FROM trip_reservations r WHERE id='${reservation}' AND trip_id=source_trip)
            OR NOT EXISTS(SELECT FROM trail_service_observations WHERE version=next_ver AND booking=next_book AND receipt='replacement-service')
            OR trail_fare_instruction(person_id,source_trip,req,'history','{}') IS DISTINCT FROM original
            OR (SELECT count(*) FROM trail_itinerary_decisions WHERE version=ver)<>2
            OR NOT EXISTS(SELECT FROM trail_service_observations WHERE version=ver AND booking=book AND receipt='original-service')
            OR NOT EXISTS(SELECT FROM trip_plan_items WHERE id=item_id AND trip_id=source_trip AND title='Private annotation')
          THEN RAISE EXCEPTION 'original history changed for ${kind}'; END IF;
        END $test$;
        ROLLBACK;`);
      t.diagnostic(kind+' copies before and after replacement preserved both receipts, review and payer history');
    }
    const trailCopy=snapshot(successor,ver(),[trailItem],randomUUID());
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${trailCopy.trip}' AND source_type='trail' AND source_id='${trail}' AND status='tentative'`),'1');
    const draftMove=change(successor,'CREATE_PROPOSAL',{proposal_type:'move_plan',decision_rule:'unanimous',
      payload_json:{source:'replan',reviewToken:randomUUID(),plan_id:trailItem,day_date:'2031-05-04',starts_at:'2031-05-04T12:00:00Z'}}).result.id;
    change(successor,'VOTE_ON_PROPOSAL',{proposal_id:draftMove,vote:'yes'});
    for(const type of ['VOTE_ON_PROPOSAL','ACCEPT_PROPOSAL']){
      const replay=kernel(command({actor_user_id:successor,trip_id:trailCopy.trip,type,
        payload:{proposal_id:draftMove,...(type==='VOTE_ON_PROPOSAL'?{vote:'yes'}:{})}}));
      assert.equal(replay.reason,'TRIP_PROPOSAL_NOT_FOUND',JSON.stringify(replay));
    }
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${trailCopy.trip}' AND source_id='${trail}' AND starts_at IS NULL AND notes IS NULL`),'1');
    assert.equal(scalar(`SELECT to_jsonb(r)::text FROM trip_reservations r WHERE id='${reservation}'`),original);
    exec(`UPDATE trails SET review_state='pending' WHERE id='${trail}'`);
    assert.equal(snapshot(successor,ver(),[trailItem],null).error,'conflict');
    const copyId=randomUUID(),version=ver();
    const copy=snapshot(successor,version,[item],copyId);
    assert.ok(copy.trip,JSON.stringify(copy));assert.equal(copy.replayed,false);
    assert.deepEqual(snapshot(successor,version,[item],copyId),{trip:copy.trip,replayed:true});
    assert.equal(scalar(`SELECT count(*) FROM trip_members WHERE trip_id='${copy.trip}'`),'1');
    assert.equal(scalar(`SELECT count(*) FROM trip_reservations WHERE trip_id='${copy.trip}'`),'0');
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${copy.trip}' AND id<>'${item}' AND notes IS NULL AND starts_at IS NULL AND status='tentative' AND title='Public museum' AND place_id='${place}'`),'1');
    assert.equal(snapshot(successor,version,[hidden],copyId).error,'conflict');
    const offer=randomUUID(),payload={offer,successor};
    const cmd=(actor:string,action:string,v=ver())=>issue(actor,'ORGANIZER_HANDOVER',{...payload,action},v);
    assert.equal(kernel(cmd(stranger,'offer')).ok,false);
    assert.equal(kernel(cmd(organizer,'offer')).ok,true);
    assert.equal(read(successor).pending.offer,offer);
    assert.equal(kernel(cmd(organizer,'accept')).ok,false);
    assert.equal(kernel(cmd(successor,'decline')).ok,true);assert.equal(read(organizer).pending,null);
    assert.equal(kernel(cmd(organizer,'offer')).ok,true);
    const stale=cmd(successor,'accept');change(organizer,'ADD_PLAN',{title:'Changed plan'});
    assert.equal(kernel(stale).ok,false);
    assert.equal(read(successor).pending,null);
    assert.equal(kernel(cmd(organizer,'offer')).ok,true);
    const accept=cmd(successor,'accept');
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${successor}','${organizer}')`);
    assert.equal(kernel(cmd(successor,'accept')).ok,false);
    exec(`DELETE FROM blocks WHERE blocker_id='${successor}' AND blocked_id='${organizer}'`);
    exec(`INSERT INTO trust_restrictions(user_id,restriction_type) VALUES('${successor}','hosting')`);
    assert.equal(kernel(cmd(successor,'accept')).ok,false);
    exec(`UPDATE trust_restrictions SET lifted_at=now() WHERE user_id='${successor}'`);
    const result=kernel(accept);assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal(kernel(accept).duplicate,true);
    assert.equal(read(organizer).organizer,successor);assert.equal(read(organizer).successors.length,0);
    assert.equal(scalar(`SELECT role FROM trip_members WHERE trip_id='${trip}' AND user_id='${organizer}'`),'member');
    assert.equal(scalar(`SELECT creator_id FROM trip_plan_items WHERE id='${item}'`),organizer);
    assert.equal(kernel(issue(organizer,'COMPLETE_TRIP',{})).ok,false);
    assert.equal(scalar(`SELECT to_jsonb(r)::text FROM trip_reservations r WHERE id='${reservation}'`),original);
    exec(`UPDATE places SET moderation_status='withheld' WHERE id='${place}'`);
    assert.equal(snapshot(organizer,ver(),[item],null).error,'conflict');
  } finally {
    deleteUser(organizer);deleteUser(successor);deleteUser(stranger);
    exec(`DELETE FROM places WHERE id IN ('${place}','${soloPlace}','${privatePlace}')`);
  }
});

it('rechecks each traveler’s imported occurrence, exact dates and unresolved locations', {skip:!HAVE_DB},()=>{
  const actor=seedUser('calendar_import'), member=seedUser('calendar_other'), trip=randomUUID(), place=randomUUID(), occurrence=randomUUID();
  const lo=2000000000, hi=lo+86400;
  const cal=(person:string)=>JSON.parse(scalar(`SELECT trip_group_native_calendar('${trip}','${person}',${lo},${hi})`)!);
  try {
    const add=(type:string,payload:object)=>kernel(command({actor_user_id:actor,trip_id:trip,type,payload}));
    assert.ok(add('CREATE_TRIP',{title:'Calendar review',destination_city:'Lisbon'}).ok);
    exec(`INSERT INTO places(id,name,normalized_name,city,status) VALUES('${place}','Stage','stage','Lisbon','active');
      INSERT INTO trip_reservations(id,trip_id,user_id,type,title,status,starts_at,ends_at)
      VALUES('${occurrence}','${trip}','${actor}','activity','Concert','confirmed',to_timestamp(${lo}),to_timestamp(${lo+3600}))`);
    assert.equal(cal(actor).complete,false);assert.equal(cal(member).complete,true);
    const plan=add('ADD_PLAN',{source_type:'manual',source_id:occurrence,place_id:place,title:'My note',
      starts_at:new Date(lo*1000).toISOString(), ends_at:new Date((lo+3600)*1000).toISOString(),notes:'Keep this note'});
    assert.ok(plan.ok,JSON.stringify(plan));
    assert.equal(cal(actor).complete,true);assert.equal(cal(actor).commitments.length,1);
    exec(`UPDATE trip_reservations SET ends_at=ends_at+interval '1 minute' WHERE id='${occurrence}'`);
    assert.equal(cal(actor).complete,false);
    assert.equal(scalar(`SELECT notes FROM trip_plan_items WHERE id='${plan.result.id}'`),'Keep this note');
    exec(`UPDATE trip_reservations SET starts_at=to_timestamp(${hi}),ends_at=to_timestamp(${hi+60}) WHERE id='${occurrence}'`);
    assert.equal(cal(actor).complete,true);
    exec(`UPDATE trip_reservations SET type='flight',starts_at=to_timestamp(${lo}),ends_at=to_timestamp(${lo+300}) WHERE id='${occurrence}'`);
    const v=Number(scalar(`SELECT version FROM trip_reservations WHERE id='${occurrence}'`));
    const decide=(who:string,p:object)=>JSON.parse(scalar(`SELECT trip_reservation_calendar_review('${who}','${trip}','${occurrence}','${JSON.stringify(p)}')`)!);
    const timed={version:v,mode:'timed',origin:place,destination:place};
    assert.equal(decide(member,timed).error,'forbidden');
    assert.equal(decide(actor,{...timed,version:v-1}).error,'conflict');
    assert.equal(decide(actor,{version:v,mode:'lodging'}).error,'conflict');
    assert.equal(decide(actor,timed).mode,'timed');
    assert.equal(cal(actor).complete,true);assert.equal(cal(actor).commitments[0].end_place,place);
    assert.equal(decide(actor,{mode:'withdraw',version:v}).mode,null);assert.equal(cal(actor).complete,false);
    exec(`UPDATE trip_reservations SET type='stay' WHERE id='${occurrence}'`);
    assert.equal(decide(actor,{mode:'lodging',version:v+1}).mode,'lodging');
    assert.deepEqual(cal(actor).commitments,[]);
    exec(`UPDATE trip_reservations SET ends_at=ends_at+interval '1 day' WHERE id='${occurrence}'`);
    assert.equal(cal(actor).complete,false);
  } finally {deleteUser(actor);deleteUser(member);exec(`DELETE FROM places WHERE id='${place}'`);}
});

it('commits imports atomically, serializes competing imports and replays a lost reply by command', {skip:!HAVE_DB},async(t)=>{
  setFlag(t,'reservation_import_enabled',true);
  const actor=seedUser('import_revision'),trip=randomUUID(),key=randomUUID();
  try{
    assert.ok(kernel(command({actor_user_id:actor,trip_id:trip,type:'CREATE_TRIP',payload:{title:'Shared booking',destination_city:'Lisbon'}})).ok);
    const facts={type:'flight',title:'Outbound',confirmation_ref:'PNR',raw_text:'Booking PNR',extraction:{},extraction_confidence:1};
    const batch={refs:['PNR'],prior:{},command:key,hash:'original',ambiguous:0,changes:[{facts}]};
    function write(b:object){return JSON.parse(scalar(`SELECT trip_write_reservation_import('${actor}','${trip}','${JSON.stringify(b)}')`)!);}
    const first=write(batch);assert.equal(first.createdCount,1);const row=first.reservations[0];
    assert.equal(write(batch).reservations[0].id,row.id);
    assert.equal(write({...batch,hash:'different'}).error,'conflict');
    assert.equal(write({...batch,command:randomUUID()}).error,'conflict');
    const valid={...batch,command:randomUUID(),prior:{[row.id]:row.version},changes:[{id:row.id,facts:{...facts,title:'Moved'}}]};
    assert.throws(()=>write({...valid,changes:[...valid.changes,{facts:{...facts,type:'invalid_type'}}]}));
    assert.equal(scalar(`SELECT title FROM trip_reservations WHERE id='${row.id}'`),'Outbound');
    assert.equal(write(valid).updatedCount,1);
    assert.equal(write({...valid,command:randomUUID()}).error,'conflict');
    exec(`DELETE FROM trip_members WHERE trip_id='${trip}' AND user_id='${actor}'`);
    const raceFacts={...facts,confirmation_ref:'RACE'};
    const compete=async()=>{
      const attempt={...batch,refs:['RACE'],command:randomUUID(),changes:[{facts:raceFacts}]};
      const sql=`SELECT trip_write_reservation_import('${actor}','${trip}','${JSON.stringify(attempt)}')`;
      const {stdout}=await promisify(execFile)('psql',['-XAt','-v','ON_ERROR_STOP=1','-d',LOCAL_DB_URL,'-c',sql]);
      return JSON.parse(stdout);
    };
    const racing=await Promise.all([compete(),compete()]);
    assert.equal(racing.filter(r=>r.createdCount===1).length,1);
    assert.equal(racing.filter(r=>r.error==='conflict').length,1);
    assert.equal(scalar(`SELECT count(*) FROM trip_reservations WHERE trip_id='${trip}' AND confirmation_ref='RACE'`),'1');
  }finally{deleteUser(actor);}
});

it('applies the reviewed date only after explicit current votes, and requires a fresh review after another change', {skip:!HAVE_DB},()=>{
  const owner=seedUser('replan_owner'),member=seedUser('replan_member'),trip=randomUUID();
  const run=(actor:string,type:string,payload:object)=>kernel(command({actor_user_id:actor,trip_id:trip,type,payload}));
  try {
    assert.ok(run(owner,'CREATE_TRIP',{title:'Replanning',destination_city:'Lisbon'}).ok);
    assert.ok(run(owner,'INVITE_PARTICIPANT',{user_id:member}).ok);
    assert.ok(run(member,'ACCEPT_INVITE',{}).ok);
    const original=run(owner,'ADD_PLAN',{title:'Museum',day_date:'2031-05-01',starts_at:'2031-05-01T14:00:00Z'});
    assert.ok(original.ok);const plan=original.result.id;
    const propose=(day:string)=>run(owner,'CREATE_PROPOSAL',{proposal_type:'move_plan',decision_rule:'unanimous',
      payload_json:{source:'replan',reviewToken:randomUUID(),plan_id:plan,day_date:day,starts_at:day+'T14:00:00Z'}});
    const vote=(actor:string,id:string,decision:string)=>run(actor,'VOTE_ON_PROPOSAL',{proposal_id:id,vote:decision});
    const accept=(id:string)=>run(owner,'ACCEPT_PROPOSAL',{proposal_id:id});
    const day=()=>scalar(`SELECT day_date FROM trip_plan_items WHERE id='${plan}'`);
    const move=propose('2031-05-02').result.id;
    assert.ok(vote(owner,move,'yes').ok);assert.ok(vote(member,move,'abstain').ok);
    assert.equal(accept(move).reason,'TRIP_PROPOSAL_VOTE_NOT_MET');assert.equal(day(),'2031-05-01');
    assert.ok(vote(member,move,'yes').ok);assert.ok(accept(move).ok);assert.equal(day(),'2031-05-02');
    exec(`UPDATE trip_plan_items SET plan_scope='optional',privacy_scope='crew',location_is_private=false WHERE id='${plan}';
      INSERT INTO trip_plan_participants(plan_id,user_id,attendance_state) VALUES('${plan}','${member}','going')`);
    const replacement=(travelers:string[])=>run(owner,'CREATE_PROPOSAL',{proposal_type:'add_plan',decision_rule:'unanimous',
      payload_json:{source:'replan',reviewToken:randomUUID(),replacement_for:plan,travelers,plan:{title:'Gallery'}}}).result.id;
    for(const party of [[member,owner].sort(),[member]]) {
      const id=replacement(party);assert.ok(vote(owner,id,'yes').ok);assert.ok(vote(member,id,'yes').ok);
      const result=accept(id);
      if(party.length===2) {assert.equal(result.reason,'TRIP_PROPOSAL_PAYLOAD_INVALID');continue;}
      assert.ok(result.ok,JSON.stringify(result));
    }
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${trip}' AND title='Gallery'`),'1');
    assert.equal(scalar(`SELECT p.plan_scope||':'||a.user_id FROM trip_plan_items p JOIN trip_plan_participants a ON a.plan_id=p.id
      WHERE p.trip_id='${trip}' AND p.title='Gallery'`),'optional:'+member);
    // The same account can return to a trip. Its old vote must never become
    // current again, even if the active electorate has the same people.
    const prior=replacement([member]);
    assert.ok(vote(owner,prior,'yes').ok);assert.ok(vote(member,prior,'yes').ok);
    assert.ok(run(owner,'REMOVE_PARTICIPANT',{user_id:member}).ok);
    assert.equal(accept(prior).reason,'TRIP_PROPOSAL_VOTE_NOT_MET');
    assert.equal(vote(member,prior,'yes').ok,false);
    assert.ok(run(owner,'INVITE_PARTICIPANT',{user_id:member}).ok);
    assert.ok(run(member,'ACCEPT_INVITE',{}).ok);
    assert.equal(accept(prior).reason,'TRIP_PROPOSAL_VOTE_NOT_MET');
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${trip}' AND title='Gallery'`),'1');
    const current=replacement([member]);
    assert.ok(vote(owner,current,'yes').ok);
    assert.equal(accept(current).reason,'TRIP_PROPOSAL_VOTE_NOT_MET');
    assert.ok(vote(member,current,'yes').ok);
    assert.ok(accept(current).ok);
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${trip}' AND title='Gallery'`),'2');
    const stale=propose('2031-05-03').result.id;
    assert.ok(vote(owner,stale,'yes').ok);assert.ok(vote(member,stale,'yes').ok);
    assert.ok(run(member,'ADD_PLAN',{title:'New obligation',day_date:'2031-05-03'}).ok);
    assert.equal(accept(stale).reason,'TRIP_PROPOSAL_VOTE_NOT_MET');assert.equal(day(),'2031-05-02');
  } finally {deleteUser(member);deleteUser(owner);}
});

it('links one reviewed occurrence, keeps destination notes local and synchronizes older owner trips', {skip:!HAVE_DB},(t)=>{
  setFlag(t,'trip_kernel_enabled',true);
  const actor=seedUser('link_owner'),other=seedUser('link_other'),origin=randomUUID(),dest=randomUUID(),item=randomUUID(),pid=randomUUID();
  const info=(trip:string,id:string|null,p:object={},viewer=actor)=>JSON.parse(scalar(
    `SELECT trip_reservation_links_for('${viewer}','${trip}',${id?"'"+id+"'":"null"},'${JSON.stringify(p)}')`)!);
  try {
    for(const trip of [origin,dest]) assert.ok(kernel(command({actor_user_id:actor,trip_id:trip,type:'CREATE_TRIP',
      payload:{title:'Calendar link',destination_city:'Boston'}})).ok);
    exec(`UPDATE trips SET timezone='America/New_York' WHERE id='${origin}';
      DELETE FROM trip_members WHERE trip_id='${origin}' AND user_id='${actor}';
      INSERT INTO trip_reservations(id,trip_id,user_id,type,title,raw_text) VALUES('${item}','${origin}','${actor}','activity','Ferry','original note')`);
    const version=()=>Number(scalar(`SELECT version FROM trip_reservations WHERE id='${item}'`));
    const confirm=(type:string)=>JSON.parse(scalar(`SELECT trip_confirm_reviewed_reservation('${actor}','${origin}','${item}',
      '${JSON.stringify({version:version(),type,title:'Ferry',startsAt:'2031-03-10T02:05:00Z',endsAt:'2031-03-10T02:15:00Z'})}',NULL)`)!);
    const first=confirm('activity'); assert.equal(first.planItem?.day_date,'2031-03-09',JSON.stringify(first));
    const fixed=confirm('transport');assert.equal(fixed.planItem.category,'transport');assert.equal(fixed.planItem.id,first.planItem.id);
    const save={action:'link',trip:dest,note:'destination note',version:version()};
    assert.equal(info(origin,item,save,other).error,'forbidden');
    assert.ok(info(origin,item,save).trips.some((t:any)=>t.id===dest && t.linked));info(origin,item,save);
    exec(`UPDATE trip_reservations SET confirmation_ref='One',extraction='{"occurrenceRef":"F1"}' WHERE id='${item}'`);
    assert.throws(()=>exec(`INSERT INTO trip_reservations(trip_id,user_id,type,title,confirmation_ref,extraction)
      VALUES('${dest}','${actor}','transport','Ferry again','One','{"occurrenceRef":"F1"}')`),/review_original_linked_reservation/);
    exec(`INSERT INTO places(id,name,normalized_name,city,status) VALUES('${pid}','Dock','dock','Boston','active')`);
    const facts={version:version(),mode:'timed',origin:pid,destination:pid};
    assert.equal(JSON.parse(scalar(`SELECT trip_reservation_calendar_review('${actor}','${origin}','${item}','${JSON.stringify(facts)}')`)!).mode,'timed');
    const calendar=(target:string)=>JSON.parse(scalar(`SELECT trip_group_native_calendar('${target}','${actor}',1920000000,1940000000)`)!);
    for(const target of [origin,dest]) assert.deepEqual(calendar(target).commitments.map((c:any)=>c.id),['reservation:'+item]);
    const projected=()=>info(dest,null).links;
    assert.equal(projected().length,1);assert.equal(projected()[0].note,'destination note');assert.equal(info(dest,null,{},other).error,'forbidden');
    exec(`UPDATE trip_reservations SET starts_at='2031-03-11T02:05Z',ends_at='2031-03-11T02:15Z' WHERE id='${item}'`);
    assert.equal(Date.parse(projected()[0].start),Date.parse('2031-03-11T02:05Z'));assert.equal(calendar(dest).complete,false);
    exec(`DELETE FROM trip_reservations WHERE id='${item}'`);
    assert.equal(projected()[0].status,'cancelled');assert.equal(scalar(`SELECT raw_text FROM trip_reservations WHERE id='${item}'`),'original note');
    assert.equal(scalar(`SELECT count(*) FROM trip_reservations WHERE trip_id='${dest}'`),'0');
    assert.deepEqual(calendar(dest).commitments,[]);info(origin,item,{action:'unlink',trip:dest});assert.deepEqual(projected(),[]);
  } finally {deleteUser(actor);deleteUser(other);exec(`DELETE FROM places WHERE id='${pid}'`);}
});

const calendarCases = [
  // D1 preserves the two exported ride windows. Use the earliest pickup as the
  // local selected time. I8 gives relative time only, so supply a fixture epoch.
  {schedule:'D1 one worker', kayakStart:1797501593, cancelRide:false, workers:1},
  {schedule:'D1 competing workers', kayakStart:1797501598, cancelRide:false, workers:2},
  {schedule:'I8 ride released', kayakStart:1797465600+41400, cancelRide:true, workers:1},
];
for (const {schedule,kayakStart,cancelRide,workers} of calendarCases) {
it(schedule+' retires only the cancelled occurrence across joined and linked calendars', {skip:!HAVE_DB},async(t)=>{
  setFlag(t,'trip_kernel_enabled',true);
  setFlag(t,'reservation_import_enabled',true);
  const ana=seedUser('day_ana'), ben=seedUser('day_ben'), origin=randomUUID(), linked=randomUUID(), dock=randomUUID(), home=randomUUID();
  const issue=(trip:string,actor:string,type:string,payload:object)=>{
    const result=kernel(command({actor_user_id:actor,trip_id:trip,type,payload}));
    assert.equal(result.ok,true,JSON.stringify(result));
    return result.result;
  };
  const calendar=(trip:string,who:string)=>JSON.parse(scalar(`SELECT trip_group_native_calendar('${trip}','${who}',1797400000,1797900000)`)!);
  const when=(s:number)=>new Date(s*1000).toISOString();
  const reviewed=(who:string,title:string,type:string,start:number,duration:number,endPlace:string)=>{
    const item=randomUUID();
    exec(`INSERT INTO trip_reservations(id,trip_id,user_id,type,title,raw_text,confirmation_ref)
      VALUES('${item}','${origin}','${who}','${type}','${title}','note-${title}','${title}-booking')`);
    const version=()=>Number(scalar(`SELECT version FROM trip_reservations WHERE id='${item}'`));
    const request={version:version(),type,title,startsAt:when(start),endsAt:when(start+duration)};
    const confirmed=JSON.parse(scalar(`SELECT trip_confirm_reviewed_reservation('${who}','${origin}','${item}','${JSON.stringify(request)}',NULL)`)!);
    assert.ok(confirmed.planItem?.id,JSON.stringify(confirmed));
    const review={version:version(),mode:'timed',origin:dock,destination:endPlace};
    assert.equal(JSON.parse(scalar(`SELECT trip_reservation_calendar_review('${who}','${origin}','${item}','${JSON.stringify(review)}')`)!).mode,'timed');
    return {item,plan:confirmed.planItem.id,version:version()};
  };
  try {
    for(const trip of [origin,linked])issue(trip,ana,'CREATE_TRIP',{title:'Recovery',destination_city:'Boston'});
    issue(origin,ana,'INVITE_PARTICIPANT',{user_id:ben});
    issue(origin,ben,'ACCEPT_INVITE',{});
    exec(`INSERT INTO places(id,name,normalized_name,city,status) VALUES('${dock}','Dock','dock','Boston','active'),('${home}','Home','home','Boston','active')`);
    const kayak=reviewed(ana,'kayak','activity',kayakStart,3600,dock);
    const ride=reviewed(ben,'ride','transport',kayakStart+3600,600,home);
    for (const who of [ana,ben]) issue(origin,who,'JOIN_PLAN',{plan_id:kayak.plan});
    issue(origin,ben,'JOIN_PLAN',{plan_id:ride.plan});
    const save={action:'link',trip:linked,note:'linked note',version:kayak.version};
    const links=JSON.parse(scalar(`SELECT trip_reservation_links_for('${ana}','${origin}','${kayak.item}','${JSON.stringify(save)}')`)!);
    assert.ok(links.trips?.some((r:any)=>r.id===linked && r.linked),JSON.stringify(links));
    // The other passenger has a shared meeting point. A private owner review
    // cannot by itself authorize the other passenger to use that location.
    exec(`UPDATE trip_plan_items SET place_id='${dock}',privacy_scope='crew',notes='keep' WHERE id='${kayak.plan}'`);
    const state=()=>({
      ana:calendar(origin,ana),ben:calendar(origin,ben),linked:calendar(linked,ana),
      plans:exec(`SELECT title||' '||status FROM trip_plan_items WHERE trip_id='${origin}' ORDER BY title`)
    });
    const start=state();
    assert.ok(start.ana.complete && start.ben.complete && start.linked.complete,JSON.stringify(start));
    assert.deepEqual(start.ana.commitments.map((c:any)=>c.id),['reservation:'+kayak.item]);
    assert.deepEqual(start.linked.commitments,start.ana.commitments);
    assert.deepEqual(start.ben.commitments.map((c:any)=>c.id).sort(),['reservation:'+ride.item,'trip:'+kayak.plan]);
    const dropped=cancelRide?ride:kayak, survivor=cancelRide?kayak:ride;
    const actor=cancelRide?ben:ana;
    const originRecord=()=>scalar(`SELECT to_jsonb(r)::text FROM trip_reservations r WHERE id='${survivor.item}'`);
    const preserved=originRecord();
    const pv=Number(scalar(`SELECT version FROM trip_plan_items WHERE id='${dropped.plan}'`));
    const request=(user:string,version=dropped.version,plan=dropped.plan,planVersion=pv)=>
      `SELECT trip_cancel_reviewed_reservation('${user}','${origin}','${dropped.item}',${version},'${plan}',${planVersion})`;
    const invoke=(sql:string)=>JSON.parse(scalar(sql)!);
    if (!cancelRide) assert.equal(invoke(request(ben)).error,'forbidden');
    assert.equal(invoke(request(actor,dropped.version+1)).error,'conflict');
    assert.equal(invoke(request(actor,dropped.version,survivor.plan)).error,'conflict');
    assert.equal(invoke(request(actor,dropped.version,dropped.plan,pv+1)).error,'conflict');
    assert.deepEqual(state(),start);
    const answers=await Promise.all(Array.from({length:workers},async()=>{
      const response=await promisify(execFile)('psql',['-XqAt','-v','ON_ERROR_STOP=1',LOCAL_DB_URL,'-c',
        'SET ROLE service_role; '+request(actor)]);
      return JSON.parse(response.stdout);
    }));
    assert.equal(answers.filter(v=>v.idempotent===true).length,workers-1,JSON.stringify(answers));
    for(const v of answers) assert.equal(v.reservation?.status,'cancelled',JSON.stringify(v));
    assert.equal(invoke(request(actor)).idempotent,true);
    const after=state();
    assert.ok(after.ana.complete && after.linked.complete && after.ben.complete,JSON.stringify(after));
    assert.deepEqual(after.plans,cancelRide?['kayak confirmed','ride cancelled']:['kayak cancelled','ride confirmed']);
    assert.deepEqual(after.ana.commitments,cancelRide?start.ana.commitments:[]);
    assert.deepEqual(after.linked.commitments,after.ana.commitments);
    assert.deepEqual(after.ben.commitments,start.ben.commitments.filter((c:any)=>c.id===(cancelRide?'trip:'+kayak.plan:'reservation:'+ride.item)));
    assert.equal(originRecord(),preserved);
    assert.equal(scalar(`SELECT count(*) FROM trip_events WHERE trip_id='${origin}' AND type='trip.plan_cancelled'`),'1');
    assert.equal(scalar(`SELECT count(*) FROM trip_reservation_events WHERE reservation_id='${dropped.item}' AND event_type='cancelled' AND actor_user_id='${actor}'`),'1');
    assert.equal(scalar(`SELECT note FROM trip_reservation_links WHERE reservation='${kayak.item}'`),'linked note');
    assert.equal(scalar(`SELECT notes FROM trip_plan_items WHERE id='${kayak.plan}'`),'keep');
    // Simulate cancellation recorded by an older writer. Its plan must no
    // longer occupy time or make a private calendar incomplete.
    exec(`UPDATE trip_reservations SET status='cancelled' WHERE id='${survivor.item}'`);
    for (const cal of [calendar(origin,ana),calendar(origin,ben),calendar(linked,ana)]) {
      assert.equal(cal.complete,true);assert.deepEqual(cal.commitments,[]);
    }
  }finally{
    // Deleting a linked reservation only cancels it (4307), and a row that stays can refuse the deletion of its
    // trip: which cascade runs first depends on the order the foreign keys were built in. So the link goes first.
    exec(`DELETE FROM trip_reservation_links WHERE trip='${linked}'`);
    deleteUser(ana); deleteUser(ben);
    exec(`DELETE FROM places WHERE id IN ('${dock}','${home}')`);
  }
});
}
