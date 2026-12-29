import assert from 'node:assert/strict';
import {fork,spawn} from 'node:child_process';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {it} from 'node:test';
import express from 'express';
import {z} from 'zod';
import {createClient} from '@supabase/supabase-js';
import {clientRightsAsBefore4399} from './clientRights.js';
import {pressedPostgresServer} from './pressedPostgres.ts';
import {asUser,setFlag,command,kernel,seedUser,deleteUser,exec,scalar,LOCAL_DB_URL} from './localDb.ts';
import {_setTestClient} from '../../lib/http.ts';
import {_setTestServiceClient} from '../../lib/supabase.ts';
import messaging from '../../routes/messaging.ts';
import groupChat from '../../routes/groupChat.ts';
import requests from '../../routes/requests.ts';
import trips from '../../routes/trips.ts';
import reservations from '../../routes/tripReservations.ts';

// Exercise the message row policy across membership gaps with its historical
// grants. The helper restores today's grants after this suite.
clientRightsAsBefore4399("messages");
const binary=process.env['TRIPS_LOCAL_POSTGREST'];
it('serves accepted succession, private copies and dated exports over the installed Trips routes', {skip:!LOCAL_DB_URL},async t=>{
  assert.ok(binary, 'Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable');
  let uri:string;
  if(/^v2_[a-z0-9_]+$/.test(LOCAL_DB_URL)) {
    const socket=process.env['PGHOST'];
    assert.ok(socket?.startsWith('/'));
    const port=process.env['PGPORT'];
    assert.ok(port && /^\d+$/.test(port));
    uri='postgresql:///'+LOCAL_DB_URL+'?host='+encodeURIComponent(socket!)+'&port='+port;
  } else {
    // The kernel job supplies a loopback URL. Keep the isolated socket mode
    // and refuse remote databases, alternate destinations and query overrides.
    const target=pressedPostgresServer(LOCAL_DB_URL);
    assert.ok(/^\/(portava_local|v2_[a-z0-9_]+)$/.test(target.pathname) && !target.search && !target.hash);
    uri=target.toString();
  }
  setFlag(t,'trip_kernel_enabled',true);
  setFlag(t,'reservation_import_enabled',true);
  setFlag(t,'telegraph_history_bound_enabled',true);
  const portProbe=createServer().listen(0,'127.0.0.1'); await once(portProbe,'listening');
  const address=portProbe.address(); assert.ok(address && typeof address==='object');
  await new Promise<void>(resolve=>portProbe.close(()=>resolve()));
  const origin='http://127.0.0.1:'+address.port, secret=randomBytes(32).toString('hex');
  const token=[{alg:'HS256',typ:'JWT'},{role:'service_role',exp:Math.floor(Date.now()/1000)+120}].map(p=>Buffer.from(JSON.stringify(p)).toString('base64url')).join('.');
  const service=token+'.'+createHmac('sha256',secret).update(token).digest('base64url');
  const pg=spawn(binary,[],{env:{...process.env,PGRST_DB_URI:uri,
    PGRST_DB_ANON_ROLE:'anon',PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:String(address.port),PGRST_JWT_SECRET:secret},stdio:'ignore'});
  const ended=once(pg,'exit');
  const people=[seedUser('owner'),seedUser('successor'),seedUser('outside')];
  const [owner,successor,outsider]=people as [string,string,string];
  const trip=randomUUID(),place=randomUUID();
  const client=createClient(origin,service,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(url,init)=>fetch(String(url).replace('/rest/v1/','/'),init)}});
  client.auth.getUser=(async(token?:string)=>({data:{user:token && people.includes(token)?{id:token,app_metadata:{},user_metadata:{}}:null},error:null})) as typeof client.auth.getUser;
  _setTestClient(client,true); _setTestServiceClient(client);
  const app=express();
  app.use(express.json());
  app.use((req,_res,next)=>{Object.assign(req,{log:{warn(){},error(){},debug(){},info(){}}});next();});
  app.use('/api',trips,reservations,requests,messaging,groupChat);
  const server=app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    let ready=false;
    for(let i=0;i<100 && pg.exitCode===null;i++){
      try{ready=(await fetch(origin+'/feature_flags?limit=0',{headers:{Authorization:'Bearer '+service}})).ok;}catch{}
      if(ready)break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.ok(ready,'Local database gateway is available');
    const bound=server.address();assert.ok(bound && typeof bound==='object');
    const appPort=bound.port;
    async function call(actor:string, path:string, body?:object, expected=200){
      const res=await fetch('http://127.0.0.1:'+appPort+'/api/trips/'+trip+'/continuity'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+actor,'content-type':'application/json'},body:body && JSON.stringify(body)});
      const result=await res.json();assert.equal(res.status,expected,JSON.stringify(result));return result;
    }
    function issue(actor:string,type:string,payload:object){
      const result=kernel(command({actor_user_id:actor,trip_id:trip,type,payload}));assert.ok(result.ok,JSON.stringify(result));return result;
    }
    issue(owner,'CREATE_TRIP',{title:'Continuity',destination_city:'Lisbon',visibility:'private'});
    issue(owner,'INVITE_PARTICIPANT',{user_id:successor});issue(successor,'ACCEPT_INVITE',{});
    exec(`INSERT INTO places(id,name,normalized_name,city,status) VALUES('${place}','Garden','garden','Lisbon','active')`);
    const item=issue(owner,'ADD_PLAN',{title:'Private note',source_type:'place',source_id:place,location_is_private:false}).result.id;
    const head=z.object({version:z.number().int(),organizer:z.string().uuid(),pending:z.object({offer:z.string().uuid()}).nullable()});
    const draftResult=z.object({trip:z.string().uuid()});
    const before=head.parse(await call(owner,''));
    await call(outsider,'',undefined,403);
    const selection={version:before.version,items:[item]};
    const doc=z.object({places:z.array(z.object({name:z.string()})),created_at:z.string(),timezone:z.string()}).parse(await call(successor,'/export',selection));
    assert.equal(doc.places[0]?.name,'Garden');assert.ok(doc.created_at && doc.timezone);
    const copy={...selection,command:randomUUID()};
    const draft=draftResult.parse(await call(successor,'/copy',copy));assert.ok(draft.trip);
    assert.equal(draftResult.parse(await call(successor,'/copy',copy)).trip,draft.trip);
    const booking=randomUUID(),start='2031-02-13T16:00:00Z',end='2031-02-13T17:00:00Z';
    exec(`INSERT INTO trip_reservations(id,trip_id,user_id,type,title,status,starts_at,ends_at)
      VALUES('${booking}','${trip}','${owner}','activity','Original','confirmed','${start}','${end}')`);
    const linked=issue(owner,'ADD_PLAN',{source_type:'manual',source_id:booking,title:'Private title',notes:'Personal note',starts_at:start,ends_at:end}).result.id;
    const reviewed={version:0,type:'activity',title:'Reviewed import',startsAt:'2031-02-14T16:00:00Z',endsAt:'2031-02-14T17:00:00Z'};
    const sync=async(review=reviewed)=>fetch('http://127.0.0.1:'+appPort+'/api/trips/'+trip+'/reservations/'+booking+'/confirm',{
      method:'POST',headers:{authorization:'Bearer '+owner,'content-type':'application/json'},body:JSON.stringify({addToPlan:true,reviewed:review})});
    const done=await sync(); assert.equal(done.status,200);
    const confirmedReview=z.object({reservation:z.object({id:z.string(),version:z.number()}),planItem:z.object({id:z.string()})});
    const initialReview=confirmedReview.parse(await done.json());
    const reservationState=()=>scalar(`SELECT json_build_array(r.version,r.title,r.updated_at,t.version,p.id,p.updated_at,
      (SELECT json_agg(json_build_array(i.id,i.version) ORDER BY i.id) FROM trip_plan_items i
        WHERE i.trip_id=t.id AND i.source_id=r.id::text))::text
      FROM trip_reservations r JOIN trips t ON t.id=r.trip_id JOIN trip_plan_items p ON p.id='${linked}' WHERE r.id='${booking}'`);
    const unchanged=reservationState(); assert.ok(unchanged);
    // A retry after a lost answer returns the original result without changing either record.
    const repeated=await sync(); assert.equal(repeated.status,200);
    const replay=confirmedReview.parse(await repeated.json());
    assert.equal(replay.reservation.id,booking);
    assert.equal(replay.planItem.id,linked);
    assert.equal(replay.reservation.version,initialReview.reservation.version);
    assert.equal(reservationState(),unchanged);
    // A different review of the same stale version must also leave the linked items untouched.
    assert.equal((await sync({...reviewed,title:'Different review'})).status,409);
    assert.equal(reservationState(),unchanged);
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE id='${linked}' AND starts_at='${reviewed.startsAt}' AND ends_at='${reviewed.endsAt}' AND notes='Personal note' AND title='Private title'`),'1');
    const dest=randomUUID();assert.ok(kernel(command({actor_user_id:owner,trip_id:dest,type:'CREATE_TRIP',payload:{title:'Other itinerary',destination_city:'Lisbon'}})).ok);
    async function linkCall(actor:string,target:string,path:string,body?:object){
      return fetch('http://127.0.0.1:'+appPort+'/api/trips/'+target+'/'+path,{method:body?'POST':'GET',
        headers:{authorization:'Bearer '+actor,'content-type':'application/json'},body:body&&JSON.stringify(body)});
    }
    const source='reservations/'+booking+'/links',version=Number(scalar(`SELECT version FROM trip_reservations WHERE id='${booking}'`));
    const fields={action:'link',trip:dest,version,note:'Destination only'};
    assert.equal((await linkCall(successor,trip,source,fields)).status,403);
    assert.equal((await linkCall(owner,trip,source,fields)).status,200);
    const {links:shared}=z.object({links:z.array(z.object({id:z.string(),note:z.string()}))}).parse(
      await (await linkCall(owner,dest,'linked-reservations')).json());
    assert.deepEqual(shared.map(row=>[row.id,row.note]),[[booking,'Destination only']]);
    assert.equal((await linkCall(outsider,dest,'linked-reservations')).status,403);
    const url='http://127.0.0.1:'+appPort+'/api/me/requests';
    async function requestsAs(actor:string,path='',body?:object,expected=200) {
      const res=await fetch(url+path,{method:body?'POST':'GET',
        headers:{authorization:'Bearer '+actor,'content-type':'application/json'},body:body&&JSON.stringify(body)});
      const result=await res.json();
      assert.equal(res.status,expected,JSON.stringify(result));
      return result;
    }
    const retry = async (actor:string,path:string,body:object,key:string,expected=200,revision?:string,port=appPort) => {
      const res=await fetch('http://127.0.0.1:'+port+'/api'+path,{method:"POST",
        headers:{authorization:'Bearer '+actor,'content-type':'application/json','Idempotency-Key':key,
          ...(revision?{'X-Trip-Invitation-Revision':revision}:{})},body:JSON.stringify(body)});
      const reply=await res.json();
      assert.equal(res.status,expected,JSON.stringify({path,reply}));
      return {reply,version:res.headers.get('x-trip-version')};
    };
    // The optional peer is a local source archive with the same loopback
    // harness. Normal CI exercises two processes built from this checkout.
    const localWorker=new URL('./tripInvitationApiProcess.ts',import.meta.url);
    const peerWorker=process.env['TRIP_INVITATION_PEER_WORKER'] || localWorker;
    const writer=process.env['TRIP_INVITATION_PEER_WRITES']==='1' ? peerWorker : localWorker;
    async function isolated<T>(worker:string|URL,drop:boolean,run:(port:number)=>Promise<T>):Promise<T>{
      const child=fork(worker,[],{
        execArgv:['--import','tsx/esm'],env:{PATH:process.env.PATH,NODE_ENV:'test',
          EVENT_MENU_RANKING_MODE:'shadow',SUPABASE_URL:'http://127.0.0.1:9',SUPABASE_SERVICE_ROLE_KEY:'dummy',
          TRIP_INVITATION_LOCAL_ORIGIN:origin},
      });
      const exit=once(child,'exit');
      const timeout=setTimeout(()=>child.kill('SIGKILL'),45000);
      try {
        const ready=once(child,'message');
        child.send({origin,service,actor:outsider,drop});
        const [address]=await Promise.race([ready,exit.then(()=>{throw new Error('Invitation API exited before listening');})]);
        const {port}=z.object({port:z.number().int().positive()}).parse(address);
        t.diagnostic(`Invitation ${drop ? 'writer' : 'retry'} pid=${child.pid} port=${port} ${worker===localWorker ? 'current' : 'peer'}`);
        return await run(port);
      } finally {
        if(!drop && child.exitCode===null) child.kill();
        const [code,signal]=await exit;
        clearTimeout(timeout);
        assert.deepEqual([code,signal],drop?[86,null]:[null,'SIGTERM']);
      }
    }
    const lost=async(path:string,key:string,review:string)=>isolated(writer,true,async port=>{
      await assert.rejects(retry(outsider,path,{},key,200,review,port),/fetch failed|socket|terminated/);
    });
    // The original process has exited. Wait for both listeners, then retry
    // on the other screen with exactly the same key and reviewed revision.
    const restarted=(path:string,key:string,review:string)=>isolated(localWorker,false,left=>
      isolated(peerWorker,false,async right=>{
        assert.notEqual(left,right);
        const before=snapshot();
        const stale=(review[0]==='0'?'1':'0')+review.slice(1);
        await Promise.all([left,right].map(port=>retry(outsider,path,{},key,409,stale,port)));
        assert.equal(snapshot(),before);
        const [first,second]=await Promise.all([
          retry(outsider,path,{},key,200,review,left),
          retry(outsider,path,{},key,200,review,right),
        ]);
        assert.deepEqual(second,first);
        assert.equal(snapshot(),before);
        return first;
      }));
    const snapshot=()=>scalar(`SELECT json_build_array(version,
      (SELECT count(*) FROM public.trip_events WHERE trip_id='${trip}'),
      (SELECT count(*) FROM public.trip_command_receipts WHERE trip_id='${trip}'),
      (SELECT md5(jsonb_agg(to_jsonb(r) ORDER BY key_hash)::text) FROM public.trip_invitation_response_scope r WHERE trip_id='${trip}'),
      (SELECT count(*) FROM public.trip_outbox WHERE trip_id='${trip}'),
      (SELECT md5(jsonb_agg(to_jsonb(m) ORDER BY user_id)::text) FROM public.trip_members m WHERE trip_id='${trip}'),
      (SELECT md5(jsonb_agg(to_jsonb(c) ORDER BY user_id)::text) FROM public.user_interaction_cooldowns c WHERE target_user_id='${outsider}'))
      FROM public.trips WHERE id='${trip}'`);
    const roster=z.object({items:z.array(z.object({id:z.string(),actor:z.object({id:z.string()}).nullable(),invitationRevision:z.string().optional()}))});
    const sentId=trip+'|'+outsider;
    const request='/trip_invite/'+trip+'/';
    const cancel={inviteeId:outsider};
    const revision=async()=>{
      const incoming=z.object({items:z.array(z.object({id:z.string(),invitationRevision:z.string().optional()}))})
        .parse(await requestsAs(outsider)).items.find(i=>i.id===trip)?.invitationRevision;
      assert.ok(incoming && /^[a-f0-9]{64}$/.test(incoming));
      const list=await fetch('http://127.0.0.1:'+appPort+'/api/me/trip-invites/pending',{headers:{authorization:'Bearer '+outsider}});
      const pending=z.object({invites:z.array(z.object({tripId:z.string(),invitationRevision:z.string()}))}).parse(await list.json());
      assert.equal(pending.invites.find(i=>i.tripId===trip)?.invitationRevision,incoming);
      return incoming;
    };
    assert.equal((await linkCall(owner,trip,'invite',{userId:outsider})).status,201);
    assert.ok(roster.parse(await requestsAs(owner)).items.some(row=>row.id===sentId));
    assert.deepEqual(await requestsAs(outsider,'/count'),{count:1});
    const originalReview=await revision();
    const current=head.parse(await call(owner,''));
    const proposal={action:'offer',successor,offer:randomUUID(),command:randomUUID(),version:current.version};
    const proposed=z.object({version:z.number().int()}).parse(await call(owner,'/handover',proposal));
    assert.equal(head.parse(await call(successor,'')).pending?.offer,proposal.offer);
    const acceptance={...proposal,action:'accept',command:randomUUID(),version:proposed.version};
    await call(owner,'/handover',acceptance,403);
    const accepted=await call(successor,'/handover',acceptance);
    assert.deepEqual(await call(successor,'/handover',acceptance),accepted);
    assert.equal(head.parse(await call(owner,'')).organizer,successor);
    const incoming=roster.parse(await requestsAs(outsider)).items.find(row=>row.id===trip);
    assert.equal(incoming?.actor?.id,successor);
    assert.ok(!roster.parse(await requestsAs(owner)).items.some(row=>row.id===sentId));
    assert.ok(roster.parse(await requestsAs(successor)).items.some(row=>row.id===sentId));
    await requestsAs(owner,request+'cancel',cancel,403);
    const cancelPath='/me/requests'+request+'cancel';
    const declinePath='/me/requests'+request+'decline';
    const acceptPath='/me/requests'+request+'accept';
    const tripPath='/trips/'+trip+'/';
    const currentReview=await revision();
    assert.notEqual(currentReview,originalReview);
    await retry(outsider,acceptPath,{},randomUUID(),409,originalReview);
    const outgoing=roster.parse(await requestsAs(successor)).items.find(row=>row.id===sentId);
    assert.equal(outgoing?.invitationRevision,currentReview);
    const cancelKey='invitation-cancel-'+currentReview;
    const cancelled=await retry(successor,cancelPath,cancel,cancelKey,200,outgoing?.invitationRevision);
    const prior=snapshot();
    assert.deepEqual(await retry(successor,'/me/requests'+request+'cancel',cancel,cancelKey),cancelled);
    await retry(successor,cancelPath,{inviteeId:owner},cancelKey,409);
    await retry(outsider,declinePath,{},cancelKey,409);
    assert.equal(snapshot(),prior);
    assert.deepEqual(await requestsAs(outsider,'/count'),{count:0});
    const invite=()=>linkCall(successor,trip,'invite',{userId:outsider});
    assert.equal((await invite()).status,201);
    const newReview=await revision();
    assert.notEqual(newReview,currentReview);
    const pendingSnapshot=snapshot();
    await retry(successor,cancelPath,cancel,cancelKey,409);
    await retry(outsider,declinePath,{},randomUUID(),409,currentReview);
    assert.equal(snapshot(),pendingSnapshot);
    const declineKey=randomUUID();
    await lost(tripPath+'decline-invite',declineKey,newReview);
    const afterLoss=snapshot();
    assert.notEqual(afterLoss,pendingSnapshot,'decline committed before the first process exited');
    const recovered=await restarted(declinePath,declineKey,newReview);
    assert.deepEqual(recovered.reply,{status:"declined",tripId:trip});
    assert.equal(recovered.version,scalar(`SELECT version FROM trips WHERE id='${trip}'`));
    await retry(outsider,acceptPath,{},declineKey,409,newReview);
    await retry(outsider,declinePath,{},declineKey,409,currentReview);
    await retry(owner,declinePath,{},declineKey,409);
    assert.equal(snapshot(),afterLoss);
    t.diagnostic('A lost Trips reply replayed through Requests with its original version, without a second mutation.');
    assert.equal((await invite()).status,403);
    assert.equal(scalar(`SELECT count(*) FROM trip_events WHERE trip_id='${trip}' AND type='trip.participant_declined'`),'1');
    assert.equal(scalar(`SELECT count(*) FROM trip_events WHERE trip_id='${trip}' AND (payload_json->'payload') ? 'invitation'`),'0');
    t.diagnostic('Transferred organizer alone could see and revoke the outgoing invitation. Kernel decline prevented a repeat.');

    const legacyAccept=randomUUID();
    // Use the same PostgREST client to verify the legacy conditional writes.
    exec(`UPDATE feature_flags SET enabled=false WHERE flag='trip_kernel_enabled';
      UPDATE user_interaction_cooldowns SET expires_at=now() WHERE user_id='${successor}' AND target_user_id='${outsider}'`);
    try {
      const oldVersion=scalar(`SELECT version FROM trips WHERE id='${trip}'`);
      assert.equal((await invite()).status,201);
      const legacyKey=randomUUID();
      const originalCancel=await retry(successor,cancelPath,cancel,legacyKey);
      assert.equal(originalCancel.version,null);
      assert.deepEqual(await retry(successor,cancelPath,cancel,legacyKey),originalCancel);
      assert.equal((await invite()).status,201);
      const pending=()=>scalar(`SELECT md5(to_jsonb(m)::text) FROM trip_members m WHERE trip_id='${trip}' AND user_id='${outsider}'`);
      const wait=()=>scalar(`SELECT expires_at FROM user_interaction_cooldowns WHERE user_id='${successor}' AND target_user_id='${outsider}' AND cooldown_type='trip_invite'`);
      const original=pending(), previous=wait(), legacyDecline=randomUUID();
      await retry(successor,cancelPath,cancel,legacyKey,409);
      await retry(outsider,declinePath,{},declineKey,409);
      assert.equal(pending(),original);
      assert.ok(original && previous);
      const constraint="fail_wait_"+randomUUID().replaceAll("-","");
      exec(`ALTER TABLE public.user_interaction_cooldowns ADD CONSTRAINT ${constraint}
        CHECK (target_user_id <> '${outsider}' OR cooldown_type <> 'trip_invite') NOT VALID`);
      try {
        const failure=await retry(outsider,declinePath,{},legacyDecline,503);
        assert.doesNotMatch(JSON.stringify(failure),/declined|constraint|P4326|fail_wait/);
        assert.equal(pending(),original);
        assert.equal(wait(),previous);
      } finally {
        exec(`ALTER TABLE public.user_interaction_cooldowns DROP CONSTRAINT ${constraint}`);
      }
      const start=Date.parse(scalar("SELECT clock_timestamp()")!);
      const first=await retry(outsider,declinePath,{},legacyDecline);
      assert.deepEqual(first.reply,{status:"declined",tripId:trip});
      const after=snapshot();
      assert.deepEqual(await retry(outsider,tripPath+'decline-invite',{},legacyDecline),first);
      assert.equal(snapshot(),after);
      assert.equal(pending(),null);
      assert.ok(Date.parse(wait()!)>=start+48*3600000);
      assert.equal((await invite()).status,403);
      exec(`UPDATE user_interaction_cooldowns SET expires_at=now() WHERE user_id='${successor}' AND target_user_id='${outsider}'`);
      assert.equal((await invite()).status,201);
      t.diagnostic("Legacy decline rolled back on a forced cooldown failure. Retry committed a 48-hour wait and refused a new invitation.");
      exec(`UPDATE trip_members SET status='invited' WHERE trip_id='${trip}' AND user_id='${outsider}'`);
      const seen=await revision();
      const beforeAcceptance=snapshot();
      await lost(acceptPath,legacyAccept,seen);
      const joined=snapshot();
      assert.notEqual(joined,beforeAcceptance,'acceptance committed before the first process exited');
      const confirmation=await restarted(tripPath+'accept-invite',legacyAccept,seen);
      assert.deepEqual(confirmation,{reply:{status:'accepted',tripId:trip,role:'member'},version:null});
      await retry(outsider,declinePath,{},legacyAccept,409);
      exec(`INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ('${outsider}','${successor}')`);
      try {
        await retry(outsider,acceptPath,{},legacyAccept,403,seen);
        await retry(outsider,tripPath+'accept-invite',{},legacyAccept,403,seen);
      } finally {
        exec(`DELETE FROM public.blocks WHERE blocker_id='${outsider}' AND blocked_id='${successor}'`);
      }
      assert.equal(snapshot(),joined);
      assert.equal(scalar(`SELECT role::text||'/'||status FROM trip_members WHERE trip_id='${trip}' AND user_id='${outsider}'`),'member/accepted');
      await requestsAs(successor,request+'cancel',cancel,400);
      await retry(successor,cancelPath,cancel,'invitation-cancel-'+seen,400,seen);
      assert.equal(snapshot(),joined);
      assert.equal(scalar(`SELECT version FROM trips WHERE id='${trip}'`),oldVersion);
      t.diagnostic('Legacy cancellation and acceptance confirmed the affected rows. Later cancellation could not remove the member.');
    } finally {
      exec("UPDATE feature_flags SET enabled=true WHERE flag='trip_kernel_enabled'");
    }
    assert.equal(scalar(`SELECT count(*) FROM trip_invitation_response_scope WHERE trip_id='${trip}'`),'5');
    t.diagnostic("Two API process exits before successful HTTP replies, cross-screen retries on fresh processes, old keys, replacement, changed host, actor, guest, action and failed write verified.");
    const [a,b]=[successor,outsider].sort();
    exec(`INSERT INTO public.user_friendships(user_a,user_b) VALUES ('${a}','${b}');
      INSERT INTO public.plan_editors(trip_id,user_id) VALUES ('${trip}','${owner}')`);
    const mine=`trip_id='${trip}' AND user_id='${outsider}'`;
    const state=()=>scalar(`SELECT role::text||'/'||status FROM trip_members WHERE ${mine}`);
    const picker=async()=>{
      const result=await linkCall(successor,trip,'invitable-users');
      assert.equal(result.status,200);
      const list=z.object({otherFollowers:z.array(z.object({id:z.string()}))}).parse(await result.json());
      return list.otherFollowers.some(person=>person.id===outsider);
    };
    const chat=()=>scalar(`SELECT count(*) FROM message_thread_members m JOIN message_threads t ON t.id=m.thread_id
      WHERE t.trip_id='${trip}' AND t.thread_type='trip' AND m.user_id='${outsider}' AND m.left_at IS NULL`);
    const opening=await linkCall(successor,trip,'chat');
    assert.equal(opening.status,200);
    const {threadId}=z.object({threadId:z.string().uuid()}).parse(await opening.json());
    const chatUrl='http://127.0.0.1:'+appPort+'/api/threads/'+threadId;
    const headers={authorization:'Bearer '+outsider};
    const history=()=>fetch(chatUrl+'/messages',{headers});
    const message=(id:string)=>exec(`INSERT INTO public.messages(id,thread_id,sender_id,body)
      VALUES ('${id}','${threadId}','${successor}','Fixture message')`);
    const readable=(id:string)=>asUser(outsider,`SELECT count(*) FROM public.messages WHERE id='${id}'`).at(-1);
    assert.equal(chat(),'1');
    let cycle=0;
    let priorKey=legacyAccept;
    let priorExit:string|null=null;
    for (const [enabled,optOut] of [[false,false],[true,false],[false,true],[true,true]] as const) {
      cycle++;
      const before=scalar(`SELECT version FROM trips WHERE id='${trip}'`);
      const ctx=randomUUID();
      const threadMember=`user_id='${outsider}' AND thread_id IN
        (SELECT id FROM message_threads WHERE trip_id='${trip}' AND thread_type='trip')`;
      const joined=()=>scalar(`SELECT joined_at FROM message_thread_members WHERE ${threadMember}`);
      const began=joined();
      if (optOut) {
        // This is the real leave handler, including the repeated request.
        const left=await fetch(chatUrl+'/leave',{method:'POST',headers});
        assert.equal(left.status,200,await left.text());
        const at=scalar(`SELECT left_at FROM message_thread_members WHERE ${threadMember}`);
        assert.ok(at);
        if (priorExit) assert.equal(at,priorExit);
        priorExit=at;
        assert.equal((await linkCall(successor,trip,'chat')).status,200);
        assert.equal((await linkCall(outsider,trip,'chat')).status,403);
        assert.equal(chat(),'0');
      }
      exec(`UPDATE feature_flags SET enabled=${enabled} WHERE flag='trip_kernel_enabled';
        UPDATE trip_members SET role='co_host',permissions='{"can_edit":true}',joined_at=now() WHERE ${mine};
        INSERT INTO public.plan_editors(trip_id,user_id) VALUES ('${trip}','${outsider}');
        INSERT INTO public.event_menu_contexts(id,session_id,device_session,viewer,surface,trip,city,origin,
          starts_s,ends_s,observed_s,until_s,budget_minor,currency,party,menu_size,interests,requirements,seen_ids,hidden_ids,share_access)
          VALUES ('${ctx}',gen_random_uuid(),gen_random_uuid(),'${outsider}','trip_planning','${trip}','Lisbon','${place}',
          100,200,90,150,0,'EUR',2,1,'{}','{step-free}','{}','{}',true);
        UPDATE trip_members SET status='left' WHERE ${mine}`);
      assert.equal(await picker(),true);
      assert.equal((await linkCall(outsider,trip,'chat')).status,403);
      assert.equal((await history()).status,403);
      const gap=randomUUID();
      message(gap);
      assert.equal(readable(gap),'0');
      const add={userId:outsider,role:'member'};
      assert.equal((await linkCall(successor,trip,'members',add)).status,409);
      const send=randomUUID(), body={userId:outsider};
      const sent=await retry(successor,tripPath+'invite',body,send,201);
      assert.equal(sent.version!==null,enabled);
      assert.equal(state(),'invited/invited');
      assert.equal(await picker(),false);
      assert.equal(scalar(`SELECT count(*) FROM public.trip_return_invitations WHERE trip_id='${trip}'
        AND traveler_id='${outsider}' AND departure->>'role'='co_host' AND departure->>'plan_editor'='true'
        AND departure->'permissions'->>'can_edit'='true'`),String(cycle));
      assert.equal(chat(),'0');
      const first=await revision();
      const pristine=snapshot();
      await retry(successor,tripPath+'invite',body,send,200);
      await retry(outsider,acceptPath,{},priorKey,409,first);
      await retry(outsider,acceptPath,{},randomUUID(),409);
      assert.equal((await linkCall(successor,trip,'members',add)).status,409);
      await call(outsider,'',undefined,403);
      const remove=await fetch('http://127.0.0.1:'+appPort+'/api'+tripPath+'members/'+outsider,
        {method:'DELETE',headers:{authorization:'Bearer '+successor}});
      assert.equal(remove.status,409);
      assert.equal(snapshot(),pristine);
      const undo=randomUUID();
      const stopped=await retry(successor,cancelPath,cancel,undo,200,first);
      assert.equal(state(),'member/left');
      assert.deepEqual(await retry(successor,cancelPath,cancel,undo,200,first),stopped);
      await retry(successor,tripPath+'invite',body,send,409);
      await retry(successor,tripPath+'members',{...body,role:'invited'},randomUUID(),201);
      const second=await revision();
      assert.notEqual(first,second);
      await retry(successor,cancelPath,cancel,undo,409,first);
      await retry(outsider,acceptPath,{},randomUUID(),409,first);
      const decline=randomUUID();
      const declined=await retry(outsider,declinePath,{},decline,200,second);
      assert.equal(state(),'member/left');
      assert.deepEqual(await retry(outsider,tripPath+'decline-invite',{},decline,200,second),declined);
      assert.equal((await invite()).status,403);
      assert.equal((await linkCall(successor,trip,'members',{...body,role:'invited'})).status,403);
      exec(`UPDATE user_interaction_cooldowns SET expires_at=now() WHERE user_id='${successor}'
        AND target_user_id='${outsider}' AND cooldown_type='trip_invite'`);
      assert.equal((await invite()).status,201);
      const final=await revision();
      assert.notEqual(final,second);
      const fresh=randomUUID();
      await retry(outsider,tripPath+'accept-invite',{},fresh,200,final);
      priorKey=fresh;
      await call(outsider,'');
      const since=joined();
      assert.equal((await linkCall(successor,trip,'chat')).status,200);
      assert.equal((await linkCall(successor,trip,'chat/sync',{})).status,200);
      assert.equal(joined(),since,'opening an active chat cannot change the interval');
      assert.equal(readable(gap),'0');
      const current=randomUUID();
      message(current);
      const page=await history();
      if (priorExit) {
        assert.equal(chat(),'0');
        assert.equal(joined(),began);
        assert.equal(scalar(`SELECT left_at FROM message_thread_members WHERE ${threadMember}`),priorExit);
        assert.equal(readable(current),'0');
        assert.equal(page.status,403);
        assert.equal((await linkCall(outsider,trip,'chat')).status,403);
      } else {
        assert.equal(chat(),'1');
        assert.notEqual(since,began);
        assert.equal(readable(current),'1');
        assert.equal(page.status,200);
        const {messages}=z.object({messages:z.array(z.object({id:z.string()}))}).parse(await page.json());
        assert.deepEqual(messages.map(m=>m.id),[current]);
        exec("UPDATE public.feature_flags SET enabled=false WHERE flag='telegraph_history_bound_enabled'");
        try {
          const later=await history();
          assert.equal(later.status,200);
          const data=z.object({messages:z.array(z.object({id:z.string()}))}).parse(await later.json());
          assert.deepEqual(data.messages.map(m=>m.id),[current],'a rollout change cannot reopen an earlier interval');
          assert.equal(readable(gap),'0');
        } finally {
          exec("UPDATE public.feature_flags SET enabled=true WHERE flag='telegraph_history_bound_enabled'");
        }
        assert.equal((await linkCall(outsider,trip,'chat')).status,200);
      }
      t.diagnostic(`kernel=${enabled} explicitExit=${optOut} active=${chat()} gap hidden on both reads, interval preserved across both syncs`);
      assert.equal(state(),'member/accepted');
      assert.equal(scalar(`SELECT count(*) FROM trip_members WHERE ${mine}
        AND permissions IS NULL AND invite_link_id IS NULL AND joined_at IS NULL`),'1');
      assert.equal(scalar(`SELECT count(*) FROM plan_editors WHERE ${mine}`),'0');
      assert.equal(scalar(`SELECT count(*) FROM plan_editors WHERE trip_id='${trip}' AND user_id='${owner}'`),'1');
      assert.equal(scalar(`SELECT share_access FROM public.event_menu_contexts WHERE id='${ctx}'`),'f');
      assert.equal(scalar(`SELECT count(*) FROM trip_events WHERE trip_id='${trip}' AND (payload_json->'payload') ? 'departure'`),'0');
      assert.equal(Number(scalar(`SELECT version FROM trips WHERE id='${trip}'`)),Number(before)+(enabled?6:0));
      t.diagnostic(`kernel=${enabled} departed co-host visible, invited, cancelled, declined, blocked for cooldown and rejoined by fresh review. Prior grants and sharing stayed withdrawn.`);
    }
    // An older trip may have no explicit membership row for its owner.
    exec(`DELETE FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${successor}'`);
    assert.equal((await linkCall(successor,trip,'chat')).status,200);
    assert.equal((await linkCall(successor,trip,'chat/sync',{})).status,200);
    assert.equal(chat(),'0');
  } finally {
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    pg.kill('SIGKILL');await ended;_setTestServiceClient(null);_setTestClient(null,false); // PostgREST does not always end on SIGTERM, and it keeps nothing
    // As in tripMembershipThreadAtomic, tear down only this fixture's
    // conversation before deleting the synthetic trip that owns it.
    exec(`DELETE FROM public.message_threads WHERE trip_id='${trip}' AND thread_type='trip'`);
    people.forEach(deleteUser);exec(`DELETE FROM places WHERE id='${place}'`);
  }
});
