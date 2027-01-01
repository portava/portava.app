import { it } from 'node:test';
import assert from 'node:assert/strict';
import { androidUploadTasks, type AndroidUploadModule } from '../androidBackgroundUpload.ts';
import { createUploadLifetime } from '../uploadLifetime.ts';
import { publicationWait, newPostcardUploadJob, runPostcardUpload, type PipelineDeps, type PostcardUploadInput } from '../postcardUploadPipeline.ts';
import { PostcardUploadQueue, queueKey } from '../postcardUploadQueue.ts';

const input: PostcardUploadInput = { asset: { uri: 'file:///private/photo.jpg', fileName: 'photo.jpg', mimeType: 'image/jpeg', isVideo: false, fileSizeBytes: 5, width: 1, height: 1, durationSeconds: null }, visibility: 'private', location: {}, addToPassport: false };
const opts = { httpMethod: 'PUT' as const, uploadType: 0, sessionType: 0, headers: { 'Content-Type': 'image/jpeg' } };
function ownerFixture() {
  let current = true;
  let observer = () => {};
  const owner = { ownerId: 'a', sessionId: 'session-a', isCurrent: () => current, invalidate: () => { current = false; } };
  const lifetime = createUploadLifetime(owner, (check) => { observer = check; return () => {}; });
  return { lifetime, change: () => { current = false; observer(); } };
}
function nativeFixture() {
  let clearCount = 0;
  let uploadCount = 0;
  const listeners = new Map<string, ((p: { owner: string }) => void) | ((p: { id: string; totalBytesSent: number; totalBytesExpectedToSend: number }) => void)>();
  const native: AndroidUploadModule = {
    wasCancelledAsync: async () => false, cancelOwnerAsync: async () => { clearCount++; },
    bindAsync: async () => {}, clearAsync: async () => { clearCount++; }, cancelAsync: async () => {},
    uploadAsync: async () => { uploadCount++; return { status: 200 }; },
    addListener: (event, listener) => { listeners.set(event, listener); return { remove: () => { listeners.delete(event); } }; },
  };
  return { native, listeners, clears: () => clearCount, uploads: () => uploadCount };
}
it('session change clears native transfers and prevents a staged task starting', async () => {
  const { lifetime, change } = ownerFixture(); const n = nativeFixture();
  try {
    const make = await androidUploadTasks(n.native, lifetime, 'https://storage.example');
    const task = make('https://storage.example/signed', 'file:///private/part', opts);
    change();
    await assert.rejects(task.uploadAsync(), /session changed/);
    assert.equal(n.uploads(), 0); assert.equal(n.clears(), 1);
  } finally { lifetime.dispose(); }
});
it('owner change while binding cannot activate a late native upload', async () => {
  const { lifetime, change } = ownerFixture(); const n = nativeFixture(); let release!: () => void;
  n.native.bindAsync = () => new Promise<void>((r) => { release = r; });
  try {
    const binding = androidUploadTasks(n.native, lifetime, 'https://storage.example');
    for (let i = 0; i < 5; i++) await Promise.resolve();
    change(); release();
    await assert.rejects(binding, /session changed/); assert.equal(n.uploads(), 0);
  } finally { lifetime.dispose(); }
});
it('a notification receipt arriving while binding prevents network work and clears the job once', async () => {
  const { lifetime } = ownerFixture(); const n = nativeFixture();
  let receipt: string | undefined;
  n.native.wasCancelledAsync = async key => key === receipt;
  n.native.bindAsync = async key => { receipt = key; };
  try {
    await assert.rejects(androidUploadTasks(n.native, lifetime, 'https://storage.example'), /cancelled/);
    assert.equal(lifetime.signal.reason, 'user');
    assert.equal(n.listeners.size, 0);
    assert.equal(n.clears(), 1);
    assert.equal(n.uploads(), 0);
  } finally { lifetime.dispose(); }
});
it('a cancel for a previous job never aborts the new job on the same account', async () => {
  const { lifetime } = ownerFixture(); const n = nativeFixture();
  try {
    const make = await androidUploadTasks(n.native, lifetime, 'https://storage.example');
    const notify = n.listeners.get('onUploadCancelled') as (event: { owner: string }) => void;
    notify({ owner: 'earlier' });
    assert.equal(lifetime.signal.aborted, false);
    assert.equal((await make('https://storage.example/signed', 'file:///private/part', opts).uploadAsync())?.status, 200);
    assert.equal(n.clears(), 0);
  } finally { lifetime.dispose(); }
});
it('notification cancellation aborts this job and removes its native listener', async () => {
  const { lifetime } = ownerFixture(); const n = nativeFixture();
  try {
    await androidUploadTasks(n.native, lifetime, 'https://storage.example');
    (n.listeners.get('onUploadCancelled') as (p: { owner: string }) => void)({ owner: 'different-job' });
    assert.equal(lifetime.signal.aborted, false);
    (n.listeners.get('onUploadCancelled') as (p: { owner: string }) => void)({ owner: lifetime.key });
    assert.equal(lifetime.signal.aborted, true); assert.equal(n.listeners.size, 0);
  } finally { lifetime.dispose(); }
});
it('on React Native, whose AbortController drops the reason, only a user cancel is stored natively', async () => {
  const Native = globalThis.AbortController;
  // Same shape as the abort-controller package React Native installs.
  globalThis.AbortController = class extends Native { override abort() { super.abort(); } };
  try {
    for (const by of ['user', 'session', 'disposed'] as const) {
      const { lifetime, change } = ownerFixture(); const n = nativeFixture(); const calls: string[] = [];
      n.native.cancelOwnerAsync = async (key) => { calls.push(`cancel ${key}`); };
      n.native.clearAsync = async (key) => { calls.push(`clear ${key}`); };
      await androidUploadTasks(n.native, lifetime, 'https://storage.example');
      if (by === 'user') lifetime.cancel(); else if (by === 'session') change(); else lifetime.dispose();
      assert.notEqual(lifetime.signal.reason, by, 'the fixture must drop the reason');
      assert.equal(lifetime.endedBy(), by);
      assert.deepEqual(calls, [`${by === 'user' ? 'cancel' : 'clear'} ${lifetime.key}`]);
      lifetime.dispose();
      assert.equal(lifetime.endedBy(), by, 'the first end wins');
    }
  } finally { globalThis.AbortController = Native; }
});
function deps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    createShell: async () => ({ ok: true, data: { id: 'post' } }), reserveSlot: async () => ({ ok: true, data: { mediaId: 'media', uploadUrl: 'signed' } }),
    readFile: async () => ({ size: 5, slice: () => new Uint8Array(5) }), resumable: { enabled: false, transport: { api: async () => ({ status: 404, body: null, retryAfter: null }), putPart: async () => ({ status: 200, retryAfter: null }) } },
    putWhole: async () => ({ ok: true }), extractPoster: async () => null, uploadPoster: async () => null,
    complete: async () => ({ ok: true, data: {} }), discardShell: async () => {}, persist: async () => {}, now: () => 1,
    env: { sleep: async () => {}, random: () => 0 }, ...overrides,
  };
}
it('account replacement during bytes pauses the original job without publishing or deleting', async () => {
  let current = true; let completed = 0; let deleted = 0;
  const job = await runPostcardUpload(newPostcardUploadJob('job', 'a', input, 1), deps({
    isCurrent: () => current,
    putWhole: async () => { current = false; return { ok: false }; },
    complete: async () => { completed++; return { ok: true, data: {} }; }, discardShell: async () => { deleted++; },
  }));
  assert.equal(job.stage, 'slot'); assert.equal(job.retryable, true); assert.equal(completed, 0); assert.equal(deleted, 0);
});
it('queue cancel interrupts the in-flight transport and cleans the original shell once', async () => {
  const storage = new Map<string, string>(); let entered!: () => void; let disposed = 0; let deleted = 0;
  const started = new Promise<void>((r) => { entered = r; });
  let resolvePut!: (value: { ok: boolean }) => void;
  const runtime = deps({ cancel: () => { resolvePut({ ok: false }); }, dispose: () => { disposed++; },
    putWhole: () => { entered(); return new Promise((r) => { resolvePut = r; }); }, discardShell: async () => { deleted++; } });
  const queue = new PostcardUploadQueue({ storage: { getItem: async (k) => storage.get(k) ?? null, setItem: async (k, v) => { storage.set(k,v); } }, accountId: async () => 'a', now: () => 1, newId: () => 'job', deps: async () => runtime });
  await queue.enqueue(input); await started; queue.cancel('job'); await queue.resumePending();
  assert.equal(JSON.parse(storage.get(queueKey('a'))!)[0].stage, 'cancelled'); assert.equal(deleted, 1); assert.equal(disposed, 1);
});
it('cancelling during shell creation ends the job instead of silently dropping the cancel request', async () => {
  let cancelled = false;
  const job = await runPostcardUpload(newPostcardUploadJob('job', 'a', input, 1), deps({
    isCancelled: () => cancelled,
    createShell: async () => { cancelled = true; return { ok: false, retryable: true, message: 'aborted' }; },
  }));
  assert.equal(job.stage, 'cancelled');
});

it('an upload enqueued during another transfer drains without waiting for a foreground event', async () => {
  const storage = new Map<string, string>(); let entered!: () => void; let release!: () => void; let id = 0; let puts = 0;
  const started = new Promise<void>((r) => { entered = r; });
  const runtime = deps({ putWhole: async () => { puts++; if (puts === 1) { entered(); await new Promise<void>((r) => { release = r; }); } return { ok: true }; } });
  const queue = new PostcardUploadQueue({ storage: { getItem: async (k) => storage.get(k) ?? null, setItem: async (k, v) => { storage.set(k,v); } }, accountId: async () => 'a', now: () => 1, newId: () => `job-${++id}`, deps: async () => runtime });
  await queue.enqueue(input); await started; await queue.enqueue(input); release(); await queue.resumePending();
  assert.equal(puts, 2);
  assert.equal(JSON.parse(storage.get(queueKey('a'))!).filter((j: { stage: string }) => j.stage === 'done').length, 2);
});

it('a persisted notification cancellation blocks replay after a fresh JS lifetime', async () => {
  const { lifetime } = ownerFixture(); const n = nativeFixture();
  n.native.wasCancelledAsync = async () => true;
  try {
    await assert.rejects(androidUploadTasks(n.native, lifetime, 'https://storage.example'), /cancelled/);
    assert.equal(lifetime.signal.reason, 'user'); assert.equal(n.uploads(), 0);
  } finally { lifetime.dispose(); }
});

it('the queue says of each job whether it began while background uploads were on', async () => {
  const job = { ...newPostcardUploadJob('one', 'a', input, 1), stage: 'slot' as const, postId: 'p', mediaId: 'm', uploadUrl: 'https://storage.test/m' };
  const stored = [job, { ...job, id: 'two', createdAt: 2, transport: 'resumable' as const }, { ...job, id: 'three', createdAt: 3, transport: 'single' as const }];
  const storage = new Map([[queueKey('a'), JSON.stringify(stored)]]); const told: unknown[] = [];
  const queue = new PostcardUploadQueue({ storage: { getItem: async (k) => storage.get(k) ?? null, setItem: async (k, v) => { storage.set(k, v); } }, accountId: async () => 'a', now: () => 1, newId: () => 'job',
    deps: async (_account, id, begun) => { told.push([id, begun]); return deps(); } });
  await queue.resumePending();
  assert.deepEqual(told, [['one', false], ['two', true], ['three', true]]);
});

it('refuses to overwrite an unreadable queue with a new upload', async () => {
  const first = newPostcardUploadJob('prior', 'a', input, 1);
  for (const raw of ['{', '', '{}', '[null]', JSON.stringify([{ ...first, accountId: 'b' }]),
    JSON.stringify([first, first]), JSON.stringify([{ ...first, stage: 'future' }]),
    JSON.stringify([{ ...first, input: { ...input, visibility: undefined } }])]) {
    let writes = 0;
    const queue = new PostcardUploadQueue({
      storage: { getItem: async () => raw, setItem: async () => { writes++; } },
      accountId: async () => 'a', now: () => 2, newId: () => 'next', deps: async () => deps(),
    });
    await assert.rejects(queue.enqueue(input));
    assert.equal(writes, 0);
  }
});

it('a transient read failure keeps the original job intact for a restart', async () => {
  const first = newPostcardUploadJob('prior', 'a', input, 1);
  let raw = JSON.stringify([first]);
  let offline = true;
  let count = 0;
  const runtime = {
    storage: { getItem: async () => { if (offline) throw new Error('read unavailable'); return raw; },
      setItem: async (_key: string, value: string) => { raw = value; } },
    accountId: async () => 'a', now: () => 2, newId: () => 'next',
    deps: async () => deps({ putWhole: async () => { count++; return { ok: true }; } }),
  };
  await assert.rejects(new PostcardUploadQueue(runtime).enqueue(input));
  assert.equal(raw, JSON.stringify([first]));
  offline = false;
  const relaunched = new PostcardUploadQueue(runtime);
  await relaunched.resumePending();
  await relaunched.resumePending();
  assert.equal(count, 1);
  const jobs = await relaunched.list();
  assert.deepEqual(jobs.map(job => [job.id, job.stage]), [['prior', 'done']]);
});

it('never returns a private list read across accounts or emits a late enqueue to the next account', async () => {
  const raw = JSON.stringify([newPostcardUploadJob('prior', 'a', input, 1)]);
  let account = 'a';
  let switchOnRead = true;
  const events: string[] = [];
  const queue = new PostcardUploadQueue({
    storage: { getItem: async () => { if (switchOnRead) account = 'b'; return raw; },
      setItem: async () => { account = 'b'; } },
    accountId: async () => account, now: () => 2, newId: () => 'next', deps: async () => deps(),
  });
  queue.subscribe(event => events.push(event.job.id));
  assert.deepEqual(await queue.list(), []);
  account = 'a';
  switchOnRead = false;
  assert.equal(await queue.enqueue(input), null);
  assert.deepEqual(events, []);
});

it('rejects an enqueue that loses its sign-in while waiting for the stored list', async () => {
  let valid = true;
  let writes = 0;
  const queue = new PostcardUploadQueue({
    storage: { getItem: async () => { valid = false; return null; }, setItem: async () => { writes++; } },
    captureAccount: () => ({ ownerId: 'a', isCurrent: () => valid }),
    accountId: async () => 'a', now: () => 2, newId: () => 'next', deps: async () => deps(),
  });
  await assert.rejects(queue.enqueue(input), /session changed/);
  assert.equal(writes, 0);
});

it('reports a post-save interruption and resumes from the original durable entry on return', async () => {
  let reads = 0;
  let raw: string | null = null;
  let completed = 0;
  const runtime = {
    storage: { getItem: async () => { if (++reads === 2) throw new Error('unavailable'); return raw; },
      setItem: async (_key: string, value: string) => { raw = value; } },
    accountId: async () => 'a', captureAccount: () => ({ ownerId: 'a', isCurrent: () => true }),
    now: () => 2, newId: () => 'next',
    deps: async () => deps({ complete: async () => { completed++; return { ok: true, data: {} }; } }),
  };
  const queue = new PostcardUploadQueue(runtime);
  const paused = new Promise<string>(resolve => queue.subscribe(e => { if (e.paused) resolve(e.job.id); }));
  const saved = await queue.enqueue(input);
  assert.equal(await paused, saved!.id);
  assert.equal(completed, 0);
  await queue.resumePending();
  assert.equal(completed, 1);
  assert.deepEqual((await queue.list()).map(job => [job.id, job.stage]), [['next', 'done']]);
});

it('cancellation after media verification never publishes and retries failed cleanup after restart', async () => {
 let cancelled=false, published=0, removes=0;
 const runtime=deps({isCancelled:()=>cancelled, complete:async()=>{cancelled=true;return {ok:true,data:{}};},
  publish:async()=>{published++;return {ok:true,data:{}};}, discardShell:async()=>{if(++removes===1)throw new Error('offline');}});
 let job=await runPostcardUpload(newPostcardUploadJob('job','a',input,1),runtime);
 assert.equal(job.stage,'cancelled');assert.equal(job.cleanupPending,true);assert.equal(published,0);
 job=await runPostcardUpload(JSON.parse(JSON.stringify(job)),runtime);
 assert.equal(job.cleanupPending,false);assert.equal(removes,2);assert.equal(published,0);
});
it('cancellation while publication acknowledgement is in flight withdraws the owned operation',async()=>{
 let cancelled=false, removes=0;
 const job=await runPostcardUpload(newPostcardUploadJob('job','a',input,1),deps({isCancelled:()=>cancelled,
  publish:async()=>{cancelled=true;return {ok:true,data:{}};},discardShell:async()=>{removes++;}}));
 assert.equal(job.stage,'cancelled');assert.equal(removes,1);
});
it('a failed publication retries only publication, retains outcome identities and sends no draft input',async()=>{
 let publish=0, upload=0;
 const runtime=deps({putWhole:async()=>{upload++;return {ok:true};},publish:async()=>++publish===1?{ok:false,retryable:true,message:'network'}:{ok:true,data:{}}});
 let job=await runPostcardUpload(newPostcardUploadJob('job','a',{...input,caption:'private caption',trackOutcomes:true},1),runtime);
 assert.equal(job.stage,'verified');assert.equal(job.retryable,true);
 const failureId=job.pendingOutcomes![0]!.event_id;
 job=await runPostcardUpload(JSON.parse(JSON.stringify(job)),runtime);
 assert.equal(job.stage,'done');assert.equal(upload,1);assert.equal(job.pendingOutcomes![0]!.event_id,failureId);
 assert.deepEqual(job.pendingOutcomes!.map(e=>e.outcome),['upload_failed','published']);
 assert.equal(JSON.stringify(job.pendingOutcomes).includes('private caption'),false);
 assert.equal(JSON.stringify(job.pendingOutcomes).includes('file:///'),false);
});
it('a durable cancelled job cannot resume bytes after queue reconstruction',async()=>{
 const storage=new Map<string,string>();let puts=0;
 const paused={...newPostcardUploadJob('job','a',input,1),stage:'slot' as const,postId:'post',mediaId:'media',uploadUrl:'signed',fileSizeBytes:5,cancelRequested:true};
 storage.set(queueKey('a'),JSON.stringify([paused]));
 const queue=new PostcardUploadQueue({storage:{getItem:async k=>storage.get(k)??null,setItem:async(k,v)=>{storage.set(k,v);}},accountId:async()=> 'a',newId:()=> 'unused',now:()=>1,deps:async()=>deps({putWhole:async()=>{puts++;return {ok:true};}})});
 await queue.resumePending();assert.equal(puts,0);assert.equal((await queue.list())[0]!.stage,'cancelled');
});

it('prepared upload copies retry local cleanup without deleting the retained saved draft',async()=>{
 let cleanup=0;
 const runtime=deps({isCancelled:()=>true,releaseUploadAsset:async job=>{assert.equal(job.input.retainedDraftAssetUri,'file:///saved-original');if(++cleanup===1)throw new Error('disk');}});
 const prepared={...input,retainedDraftAssetUri:'file:///saved-original'};
 let job=await runPostcardUpload(newPostcardUploadJob('job','a',prepared,1),runtime);
 assert.equal(job.stage,'cancelled');assert.equal(job.localAssetPending,true);
 job=await runPostcardUpload(JSON.parse(JSON.stringify(job)),runtime);
 assert.equal(job.localAssetPending,false);assert.equal(cleanup,2);
});
it('account change during durable enqueue marks the old account job cancelled before it can ever publish',async()=>{
 const storage=new Map<string,string>();let account='a',published=0;
 const queue=new PostcardUploadQueue({storage:{getItem:async k=>storage.get(k)??null,setItem:async(k,v)=>{storage.set(k,v);account='b';}},accountId:async()=>account,newId:()=> 'job',now:()=>1,deps:async()=>deps({publish:async()=>{published++;return {ok:true,data:{}};}})});
 assert.equal(await queue.enqueue(input,{start:false}),null);assert.equal(JSON.parse(storage.get(queueKey('a'))!)[0].cancelRequested,true);
 account='a';await queue.resumePending();assert.equal(published,0);
});

it('cancellation during publication journal acknowledgement retains the draft and retries withdrawal',async()=>{
 let cancelled=false,cleared=0,removed=0,doneEmitted=0;
 const job=await runPostcardUpload(newPostcardUploadJob('job','a',{...input,draftKey:'draft'},1),deps({publish:async()=>({ok:true,data:{}}),persist:async job=>{if(job.stage==='done')cancelled=true;},finishLocalDraft:async()=>{cleared++;},discardShell:async()=>{removed++;}}),{isCancelled:()=>cancelled,onStage:job=>{if(job.stage==='done')doneEmitted++;}});
 assert.equal(job.stage,'cancelled');assert.equal(removed,1);assert.equal(cleared,0);assert.equal(doneEmitted,0);
});

it('cancellation of an acknowledged job persists one cancellation outcome and retains the saved draft', async () => {
 const storage=new Map<string,string>();let cleared=0,removed=0;const events:string[]=[];
 const done={...newPostcardUploadJob('job','a',{...input,trackOutcomes:true},1),stage:'done' as const,postId:'post',mediaId:'media',localDraftPending:true};
 storage.set(queueKey('a'),JSON.stringify([done]));
 const queue=new PostcardUploadQueue({storage:{getItem:async k=>storage.get(k)??null,setItem:async(k,v)=>{storage.set(k,v);}},accountId:async()=> 'a',newId:()=> 'unused',now:()=>1,deps:async()=>deps({finishLocalDraft:async()=>{cleared++;},discardShell:async()=>{removed++;},recordOutcome:async event=>{events.push(event.outcome);return true;}})});
 await queue.cancel('job');await queue.resumePending();await queue.resumePending();
 assert.equal(cleared,0);assert.equal(removed,1);assert.deepEqual(events,['upload_cancelled']);
 const saved=(await queue.list())[0]!;assert.equal(saved.stage,'cancelled');assert.equal(saved.localDraftPending,false);assert.equal(saved.cleanupPending,false);
});

it('exhausted retries still deliver a structured failure outcome', async () => {
 const storage=new Map<string,string>();const events:string[]=[];
 const paused={...newPostcardUploadJob('job','a',{...input,trackOutcomes:true},1),stage:'slot' as const,postId:'post',mediaId:'media',runs:100};
 storage.set(queueKey('a'),JSON.stringify([paused]));
 const queue=new PostcardUploadQueue({storage:{getItem:async k=>storage.get(k)??null,setItem:async(k,v)=>{storage.set(k,v);}},accountId:async()=> 'a',newId:()=> 'unused',now:()=>1,deps:async()=>deps({recordOutcome:async event=>{events.push(event.outcome);assert.equal(event.failure_code,'unknown');return true;}})});
 await queue.resumePending();await queue.resumePending();
 assert.deepEqual(events,['upload_failed']);assert.equal((await queue.list())[0]!.stage,'failed');
});

it('retains the first cancellation cause when native AbortSignal lacks reason', async () => {
  for (const cause of ['user', 'session', 'disposed'] as const) {
    const { lifetime, change } = ownerFixture();
    Object.defineProperty(lifetime.signal, 'reason', { value: undefined });
    const { native } = nativeFixture();
    const calls: string[] = [];
    native.cancelOwnerAsync = async key => { calls.push('cancel:' + key); };
    native.clearAsync = async key => { calls.push('clear:' + key); };
    await androidUploadTasks(native, lifetime, 'https://storage.example');
    if (cause === 'user') lifetime.cancel();
    if (cause === 'session') change();
    lifetime.dispose();
    lifetime.cancel();
    assert.equal(lifetime.signal.aborted, true);
    assert.equal(lifetime.endedBy(), cause);
    assert.deepEqual(calls, [(cause === 'user' ? 'cancel:' : 'clear:') + lifetime.key]);
  }
});

it('a media_not_ready publication conflict keeps the verified job without discarding or reuploading', async () => {
  assert.equal(publicationWait(409, {error:'draft_cancelled'}), null);
  assert.equal(publicationWait(400, {error:'media_not_ready'}), null);
  const message = publicationWait(409, {error:'media_not_ready'});
  assert.ok(message);
  assert.equal(publicationWait(409, {error:'held_for_review'}), message); // a moderator holds the draft (routes/postcardDrafts.ts)
  let uploads=0, discarded=0, publications=0;
  const runtime=deps({
    putWhole: async()=>{uploads++;return {ok:true};},
    discardShell: async()=>{discarded++;},
    publish: async()=>++publications===1 ? {ok:false,retryable:true,message} : {ok:true,data:{}},
  });
  const paused=await runPostcardUpload(newPostcardUploadJob('job','a',input,1),runtime);
  assert.equal(paused.stage,'verified');
  assert.equal(paused.retryable,true);
  assert.equal(paused.lastError,message);
  const done=await runPostcardUpload(JSON.parse(JSON.stringify(paused)),runtime);
  assert.equal(done.stage,'done');
  assert.deepEqual({uploads,discarded,publications},{uploads:1,discarded:0,publications:2});
});
