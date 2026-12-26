import {after,afterEach,before,beforeEach,describe,it,mock} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import sharp from 'sharp';
import telegraphForwardRouter from '../routes/telegraphForward.js';
import {getServiceClient,isPostgrestBackedClient,isServiceClientReady,_setTestServiceClient} from '../lib/supabase.js';
import {isHotPathCacheableClient} from '../lib/hotPathCache.js';
import {migrationContracts} from '../lib/capability/v2MigrationContracts.js';
import {runForwardMediaSweepTick} from '../lib/telegraphForwardMediaSweep.js';
import {awaitLoggerTransportReady} from './helpers/loggerTransportReady.js';
import {boundedServiceFetch} from '../lib/boundedServiceFetch.js';
import {runOutcomeRetentionTick} from '../lib/telegraphOutcomeRetention.js';
import type {SupabaseClient} from '@supabase/supabase-js';
describe('bounded service operation transport',()=>{
 it('bounds headers and aborts the underlying request',async()=>{let signal:AbortSignal|undefined;const fetcher=boundedServiceFetch(100,10,async(_input,init)=>{signal=init?.signal??undefined;return new Promise(()=>{});});await assert.rejects(fetcher('https://fixture.invalid'),/deadline/);assert.equal(signal?.aborted,true);});
 it('bounds body decoding as well as headers',async()=>{let signal:AbortSignal|undefined;const fetcher=boundedServiceFetch(100,10,async(_input,init)=>{signal=init?.signal??undefined;return new Response(new ReadableStream({start(){}}));});await assert.rejects(fetcher('https://fixture.invalid'),/deadline/);assert.equal(signal?.aborted,true);});
 it('one overall deadline covers later requests, including after slow processing',async()=>{let reads=0;const fetcher=boundedServiceFetch(15,100,async()=>{reads++;return new Response('ok');});assert.equal(await (await fetcher('https://fixture.invalid')).text(),'ok');await new Promise(r=>setTimeout(r,25));await assert.rejects(fetcher('https://fixture.invalid'),/deadline/);assert.equal(reads,1);});
 it('passes response headers/body and refuses already-aborted calls',async()=>{let reads=0;const fetcher=boundedServiceFetch(100,100,async()=>{reads++;return new Response('bytes',{status:201,headers:{'Content-Type':'image/png'}});});const r=await fetcher('https://fixture.invalid');assert.equal(r.status,201);assert.equal(r.headers.get('content-type'),'image/png');assert.equal(await r.text(),'bytes');const abort=new AbortController();abort.abort();await assert.rejects(fetcher('https://fixture.invalid',{signal:abort.signal}),/aborted/);assert.equal(reads,1);});
});
describe('outcome retention scheduler',()=>{
 it('purges bounded batches independently of feature activation',async()=>{let calls=0;const c={async rpc(name:string){assert.equal(name,'telegraph_purge_outcome_feedback');calls++;return {data:calls===1?1000:2,error:null};}};const r=await runOutcomeRetentionTick(c as unknown as SupabaseClient);assert.equal(calls,2);assert.equal(r.deleted,1002);assert.equal(r.backlog,false);assert.equal(r.consecutiveFailures,0);});
 it('caps a large backlog at twenty batches',async()=>{let calls=0;const c={async rpc(){calls++;return {data:1000,error:null};}};const r=await runOutcomeRetentionTick(c as unknown as SupabaseClient);assert.equal(calls,20);assert.equal(r.backlog,true);});
 it('reports unavailable cleanup instead of successful deletion',async()=>{const c={async rpc(){return {data:null,error:{message:'offline'}};}};const r=await runOutcomeRetentionTick(c as unknown as SupabaseClient);assert.equal(r.deleted,0);assert.equal(r.consecutiveFailures,1);});
});

// ── The limit of a job, through the real service client ──────────────────────
// The client is the one lib/supabase.ts builds, and the jobs are the real ones. Only the
// network behind them is a stand-in, so nothing leaves this process. The clock stands still,
// and runs only while a request is on its way: a second a step, until the answer is there or
// whoever asked has given up. So five minutes cost nothing, and the times are exact.
const MINUTE=60_000,SILENT=60*MINUTE;
const ME='aaaaaaaa-0000-4000-8000-000000000001',SOURCE_THREAD='bbbbbbbb-0000-4000-8000-000000000001',TARGET_THREAD='dddddddd-0000-4000-8000-000000000001',PHOTO='cccccccc-0000-4000-8000-000000000001';
const turn=()=>new Promise<void>(done=>setImmediate(done));
interface Asked { method:string; path:string; name:string; query:string }
type Answer=(asked:Asked,body:any)=>unknown;
const world={files:new Set<string>(),journal:new Map<string,{id:string;forwarder_id:string;state:string;storage_paths:string[]}>(),sent:[] as Asked[],takes:(_:Asked)=>0,photo:Buffer.alloc(0)};
const rows:Record<string,unknown>={
 profiles:{id:ME,account_status:'active',user_account_states:[]},
 messages:{id:PHOTO,thread_id:SOURCE_THREAD,sender_id:ME,body:'',msg_type:'media',subtype:null,media_url:`post-media/${ME}/source.jpg`,media_type:'image',created_at:'2026-12-01T00:00:00.000Z'},
 message_threads:{id:TARGET_THREAD,is_e2ee:false,status:'active',thread_type:'direct'},
 message_thread_members:{user_id:ME,left_at:null},
};
const rpc:Record<string,Answer>={
 synthetic_question:()=>['answer'],
 telegraph_purge_outcome_feedback:()=>7,
 account_recovery_status:(_,body)=>({userId:body.p_user,accountStatus:'active',mediaAccessAllowed:true}),
 telegraph_prepare_media_forward:(_,body)=>{const base=`${ME}/telegraph-forwards/${body.p_id}/0`,paths=[base,`${base}.thumb.jpg`];world.journal.set(body.p_id,{id:body.p_id,forwarder_id:ME,state:'preparing',storage_paths:paths});return {outcome:'prepared',id:body.p_id,paths,capability:'SOURCE_POLICY'};},
 telegraph_finish_media_forward:(_,body)=>{world.journal.get(body.p_id)!.state='ready';return {outcome:'forwarded',messageId:body.p_id,createdAt:'2026-12-24T00:00:00.000Z',capability:'SOURCE_POLICY'};},
 telegraph_claim_forward_media_cleanup:()=>[...world.journal.values()].filter(job=>job.state==='abandoned'),
};
const network:typeof fetch=async(input,init)=>{
 const url=new URL(String(input)),asked:Asked={method:init?.method??'GET',path:decodeURIComponent(url.pathname),name:url.pathname.split('/').pop()!,query:decodeURIComponent(url.search)};
 world.sent.push(asked);
 for(let left=world.takes(asked);left>0;left-=1000){if(init?.signal?.aborted)throw init.signal.reason;mock.timers.tick(1000);await turn();}
 if(init?.signal?.aborted)throw init.signal.reason;
 const file=/^\/storage\/v1\/object\/post-media\/(.+)/.exec(asked.path)?.[1];
 if(file&&asked.method==='GET')return new Response(new Uint8Array(world.photo));
 if(file){world.files.add(file);return Response.json({Id:'1',Key:file});}
 const body=typeof init?.body==='string'&&init.body?JSON.parse(init.body):{};
 if(asked.path==='/storage/v1/object/post-media'){for(const path of body.prefixes)world.files.delete(path);return Response.json([]);}
 if(asked.path==='/auth/v1/user')return Response.json({id:ME});
 if(asked.path.includes('/rpc/'))return Response.json(rpc[asked.name]!(asked,body));
 if(asked.name==='telegraph_forward_media_jobs'){for(const id of world.journal.keys())if(asked.query.includes(id))world.journal.delete(id);return Response.json([]);}
 if(asked.name==='schema_migration_ledger')return Response.json(migrationContracts.map(([filename,checksum])=>({filename,checksum})));
 if(asked.name==='feature_flags')return Response.json([{enabled:asked.query.includes('telegraph_forwarding_enabled')}]);
 return Response.json(rows[asked.name]?[rows[asked.name]]:[]);
};
/** What the client says, and how long it took on the clock of this file. A call that nobody ends is reported and not waited for. */
async function timed<T>(work:PromiseLike<T>):Promise<{result:T|'still waiting';ms:number}>{
 const from=Date.now();let over=false; // without an end of its own the wait would go on under the real clock, and the process with it
 const idle=async()=>{for(let quiet=0,seen=-1;quiet<200&&!over;quiet++){await turn();if(seen!==Date.now()){seen=Date.now();quiet=0;}}return 'still waiting' as const;};
 try{return {result:await Promise.race([work,idle()]),ms:Date.now()-from};}finally{over=true;}
}
const ask=async(client:any):Promise<unknown>=>{const {data,error}=await client.rpc('synthetic_question');return error?error.message:data;};
const about=(ms:number,limit:number)=>assert.ok(ms>=limit&&ms<=limit+2000,`${ms} ms, and the limit is ${limit}`);

describe('a time limit counts for the job that asked for it, and for nobody else',{timeout:20_000},()=>{
 const ordinary=globalThis.fetch;let server:http.Server,port=0;
 before(async()=>{
  assert.ok(isServiceClientReady,'run with the synthetic address and key of the test script');
  await awaitLoggerTransportReady(); // before the clock is a stand-in, see there
  world.photo=await sharp({create:{width:8,height:8,channels:3,background:'#ee4433'}}).jpeg().toBuffer();
  const app=express();app.use(express.json());app.use('/api',telegraphForwardRouter);
  server=app.listen(0,'127.0.0.1');await new Promise(done=>server.once('listening',done));port=(server.address() as {port:number}).port;
 });
 after(()=>{server.closeAllConnections();server.close();});
 beforeEach(()=>{
  mock.timers.enable({apis:['setTimeout','Date'],now:Date.parse('2026-12-24T12:00:00.000Z')});
  world.files.clear();world.journal.clear();world.sent.length=0;world.takes=()=>0;
  globalThis.fetch=network;_setTestServiceClient(null);
 });
 afterEach(async()=>{for(let i=0;i<20;i++)await turn();globalThis.fetch=ordinary;_setTestServiceClient(null);mock.timers.reset();});

 it('a limited call after an ordinary one is limited',async()=>{
  assert.deepEqual(await ask(getServiceClient()),['answer']);
  world.takes=()=>SILENT;
  const {result,ms}=await timed(ask(getServiceClient(boundedServiceFetch(5*MINUTE,30_000))));
  assert.match(String(result),/service_operation_deadline/);about(ms,30_000);
 });
 it('an ordinary call after a limited one is not limited, neither by its end nor by its limit for one request',async()=>{
  const job=getServiceClient(boundedServiceFetch(5*MINUTE,30_000));
  assert.deepEqual(await ask(job),['answer']);
  mock.timers.tick(6*MINUTE);
  assert.match(String(await ask(job)),/service_operation_deadline/,'the time of the job is over');
  assert.deepEqual(await ask(getServiceClient()),['answer']);
  world.takes=()=>2*MINUTE;
  assert.deepEqual(await ask(getServiceClient()),['answer'],'a slow answer is still waited for');
 });
 it('each job counts from its own start, and everybody else shares one client',async()=>{
  const first=getServiceClient(boundedServiceFetch(MINUTE)),shared=getServiceClient();
  mock.timers.tick(2*MINUTE);
  const second=getServiceClient(boundedServiceFetch(MINUTE));
  assert.match(String(await ask(first)),/service_operation_deadline/);
  assert.deepEqual(await ask(second),['answer']);
  assert.equal(new Set([first,second,shared]).size,3);assert.equal(getServiceClient(),shared);
 });
 it('the client of a job is a real one to the account gate, and its answers are not remembered for others',()=>{
  const job=getServiceClient(boundedServiceFetch()),shared=getServiceClient();
  assert.deepEqual([isPostgrestBackedClient(job),isHotPathCacheableClient(job)],[true,false]);
  assert.deepEqual([isPostgrestBackedClient(shared),isHotPathCacheableClient(shared)],[true,true]);
 });
 it('a read is repeated while the job has time, and not once it is over',async()=>{
  const reads=()=>world.sent.filter(asked=>asked.name==='messages').length;
  const read=async(client:any)=>{const {data,error}=await client.from('messages').select('id');return error?error.message:data;};
  world.takes=()=>SILENT;
  const over=await timed(read(getServiceClient(boundedServiceFetch(MINUTE,MINUTE))));
  assert.match(String(over.result),/service_operation_deadline/);about(over.ms,MINUTE);assert.equal(reads(),1);
  // One slow answer, with time left: the client waits a second and asks again.
  world.sent.length=0;world.takes=()=>reads()===1?SILENT:0;
  const again=read(getServiceClient(boundedServiceFetch(5*MINUTE,30_000)));
  for(let step=0;step<100&&reads()<2;step++){await turn();mock.timers.tick(100);}
  assert.equal(reads(),2);
  assert.deepEqual(await again,[rows.messages]);
 });

 it('the retention of feedback ends when the database is silent, and says so',async()=>{
  const failures=(await runOutcomeRetentionTick()).consecutiveFailures;assert.equal(failures,0);
  await ask(getServiceClient());world.takes=()=>SILENT;
  const {result,ms}=await timed(runOutcomeRetentionTick());
  assert.notEqual(result,'still waiting');about(ms,30_000);
  assert.equal((result as Awaited<ReturnType<typeof runOutcomeRetentionTick>>).consecutiveFailures,1);
  world.takes=()=>0;
  assert.equal((await runOutcomeRetentionTick()).consecutiveFailures,0,'the next pass has a limit of its own');
 });
 it('the clean-up of forwarded files ends when Storage is silent, and its next pass finishes the work',async()=>{
  const id='eeeeeeee-0000-4000-8000-000000000001',path=`${ME}/telegraph-forwards/${id}/0`;
  world.files.add(path);world.journal.set(id,{id,forwarder_id:ME,state:'abandoned',storage_paths:[path]});
  await ask(getServiceClient());world.takes=asked=>asked.path.startsWith('/storage/')?SILENT:0;
  const {result,ms}=await timed(runForwardMediaSweepTick());
  assert.notEqual(result,'still waiting');about(ms,30_000);
  assert.equal((result as Awaited<ReturnType<typeof runForwardMediaSweepTick>>).consecutiveFailures,1);
  assert.deepEqual([world.files.has(path),world.journal.has(id)],[true,true]);
  world.takes=()=>0;
  assert.equal((await runForwardMediaSweepTick()).consecutiveFailures,0);
  assert.deepEqual([world.files.size,world.journal.size],[0,0]);
 });

 const forward=()=>new Promise<number>((done,failed)=>{
  const request=http.request({host:'127.0.0.1',port,path:`/api/threads/${TARGET_THREAD}/forward`,method:'POST',headers:{authorization:'Bearer synthetic','content-type':'application/json'}},response=>{response.resume();response.on('end',()=>done(response.statusCode!));});
  request.on('error',failed);request.end(JSON.stringify({sourceMessageId:PHOTO}));
 });
 const isFile=(asked:Asked)=>asked.path.startsWith('/storage/v1/object/post-media/');
 it('a large file on a slow line is copied: 100 seconds to read it and 100 to store it',async()=>{
  world.takes=asked=>isFile(asked)&&!asked.path.endsWith('.thumb.jpg')?100_000:0;
  const from=Date.now();
  assert.equal(await forward(),201);assert.equal(Date.now()-from,200_000);
  assert.equal(world.files.size,2);assert.deepEqual([...world.journal.values()].map(job=>job.state),['ready']);
 });
 it('a copy whose line goes silent ends after two minutes and leaves nothing behind',async()=>{
  world.takes=asked=>isFile(asked)?SILENT:0;
  const from=Date.now();
  assert.equal(await forward(),503);about(Date.now()-from,2*MINUTE);
  assert.deepEqual([world.files.size,world.journal.size],[0,0]);
 });
 it('a copy that used up its five minutes still removes what it stored',async()=>{
  let profiles=0;
  // 110 + 110 + 60 seconds for the files. Then the author is looked up once more, without an answer.
  world.takes=asked=>isFile(asked)?asked.path.endsWith('.thumb.jpg')?60_000:110_000:asked.name==='profiles'&&asked.query.includes('handle')&&++profiles===2?SILENT:0;
  const from=Date.now();
  assert.equal(await forward(),503);about(Date.now()-from,5*MINUTE);
  assert.equal(world.sent.filter(asked=>isFile(asked)&&asked.method==='POST').length,2,'both files were stored');
  assert.deepEqual([world.files.size,world.journal.size],[0,0]);
  assert.deepEqual(await ask(getServiceClient()),['answer']);
 });
});
