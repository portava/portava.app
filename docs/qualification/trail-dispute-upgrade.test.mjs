// Run from either checkout's artifacts/api-server directory. This compatibility
// report is diagnostic. It does not approve a rollout or exercise a real journal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const owner = 'src/services/payments/trailFareAuthority.ts';
const migration = 'src/migrations/4320_trail_fare_disputes.sql';
const load = file => import(pathToFileURL(resolve(file)).href);
const at = '2026-12-16T12:00:00.000Z';
const ids = {
  instruction:'00000000-0000-4000-8000-000000000001',
  payer:'00000000-0000-4000-8000-000000000002',
  trip:'00000000-0000-4000-8000-000000000003',
};

test('compare Trail loss acknowledgements across recorder versions with no network',async t=>{
  assert.equal(process.env.SUPABASE_URL, 'http://127.0.0.1:9');
  assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY, 'dummy');
  const block = t.mock.method(globalThis,'fetch',async()=>{ throw new Error('unexpected network request'); });
  const { _setTestServiceClient } = await load('src/lib/supabase.ts');
  const { recordFareDispute } = await load(owner);
  t.after(()=>_setTestServiceClient(null));
  t.diagnostic(JSON.stringify({migration4320:hash(migration),owner:hash(owner)}));
  const observed = [];
  for (const state of ['won','lost']) {
    for (const shape of ['original','extended']) {
      const result = {state,amount_minor:60,currency:'USD',at};
      if (shape === 'extended' && state === 'lost') result.chargeback = ids;
      let calls = 0;
      _setTestServiceClient({rpc:async name=>{
        assert.equal(name,'trail_record_fare_dispute');
        calls++;
        return {data:structuredClone(result),error:null};
      }});
      const posts = [];
      const snap = {disputeRef:'local-dispute',intentRef:'local-intent',recipientRef:null,
        state,amount:{amountMinor:60,currency:'USD'},updatedAt:at};
      const status = await recordFareDispute({id:'fixture'},snap,{
        post:async row=>{ posts.push(row); return {ok:true}; },
      });
      assert.equal(calls,1);
      if (state === 'won') {
        assert.equal(status,'recorded');
        assert.equal(posts.length,0);
      }
      for (const row of posts) {
        assert.equal(row.kind,'chargeback');
        assert.equal(row.subjectId,ids.instruction);
        assert.deepEqual(row.fare,{payer:ids.payer,trip:ids.trip});
        assert.equal(row.currency,'USD');
        assert.deepEqual(row.entries.map(entry=>entry.amountMinor).sort((a,b)=>a-b),[-60,60]);
      }
      observed.push({state,shape,status,postAttempts:posts.length});
    }
  }
  assert.equal(block.mock.callCount(),0);
  t.diagnostic(JSON.stringify(observed));
});

if (process.env.PAYMENTS_NEXT_API) test('exercise a rolling change with one shared processed-event history',async t=>{
  assert.equal(process.env.SUPABASE_URL,'http://127.0.0.1:9');
  assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY,'dummy');
  const block=t.mock.method(globalThis,'fetch',async()=>{ throw new Error('unexpected network request'); });
  const processor='src/services/payments/bookingPayments/webhookProcessor.ts';
  const roots=[process.cwd(),process.env.PAYMENTS_NEXT_API];
  const handlers=[];
  let extended=false, calls=0, marked=false;
  for (const root of roots) {
    const { _setTestServiceClient } = await load(resolve(root,'src/lib/supabase.ts'));
    t.after(()=>_setTestServiceClient(null));
    _setTestServiceClient({rpc:async name=>{
      assert.equal(name,'trail_record_fare_dispute');
      calls++;
      return { data:{state:'lost',currency:'USD',at,amount_minor:60,...(extended?{chargeback:ids}:{})}, error:null };
    }});
    handlers.push((await load(resolve(root,processor))).processPaymentWebhook);
    t.diagnostic(JSON.stringify({handler:hash(resolve(root,processor)),owner:hash(resolve(root,owner))}));
  }
  const event = {provider:'fixture', providerEventId:'same-delivery', occurredAt:at, body:{kind:'dispute',
    dispute:{disputeRef:'local-loss',intentRef:'fixture-intent',recipientRef:null,state:'lost',updatedAt:at,
      amount:{currency:'USD',amountMinor:60}}}};
  const journal=[];
  const deps={
    provider:{id:event.provider,verifyAndParseWebhook:async()=>({status:'ok',value:event})},
    store:{
      recordWebhookEvent:async()=>({ok:true,value:{alreadyProcessed:marked}}),
      findPaymentByIntent:async()=>({ok:true,value:null}),
      markWebhookEventProcessed:async()=>{marked=true;return {ok:true};},
    },
    ledger:{post:async row=>{journal.push(row);return {ok:true};}},
  };
  const missing=[];
  for (const [label,steps] of [
    ['old then new, recorder changes later',[[0,false],[1,true]]],
    ['old then new, recorder changes first',[[0,true],[1,true]]],
    ['new then new, retry after recorder upgrade',[[1,false],[1,true],[1,true]]],
    ['new only, duplicate delivery',[[1,true],[1,true]]],
  ]) {
    calls=0;
    marked=false;
    journal.length=0;
    const responses=[];
    for (const [handler,shape] of steps) {
      extended=shape;
      const result=await handlers[handler](deps,{});
      responses.push([result.httpStatus,result.body.outcome??result.body.error]);
    }
    t.diagnostic(JSON.stringify({label,responses,calls,marked,postAttempts:journal.length}));
    assert.equal(journal.length<=1,true);
    if (marked && !journal.length) missing.push(label);
    if (steps[0][0]===1) {
      assert.equal(journal.length,1);
      assert.equal(journal[0].subjectId,ids.instruction);
      assert.equal(marked,true);
    }
  }
  assert.equal(block.mock.callCount(),0);
  if (process.env.CHECK_TRAIL_LOSS_JOURNAL==='1')
    assert.deepEqual(missing,[], 'Acknowledged losses with zero posting attempts after ordinary redelivery');
});
