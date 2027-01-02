// The master provider has already produced these events. Replay their observed
// snapshots through the app's payment event and journal owners on a frozen checkout.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash,createHmac} from 'node:crypto';
import {applyPaymentEvent,emptyPaymentEventState} from '../../../artifacts/api-server/src/services/payments/paymentEventFold.ts';
import {planPaymentPostings} from '../../../artifacts/api-server/src/services/payments/bookingPayments/ledgerPostings.ts';
import {createMemoryLedger} from '../../../artifacts/api-server/src/test/helpers/memoryBookingPayments.ts';
import {sampleIntent} from '../../../artifacts/api-server/src/test/helpers/paymentFixtures.ts';

const [receiptPath,worldsPath,outPath]=process.argv.slice(2);
const receipt=JSON.parse(readFileSync(receiptPath,'utf8'));
const bytes=readFileSync(worldsPath);
assert.equal(createHash('sha256').update(bytes).digest('hex'),receipt.input_sha256);
const worlds=JSON.parse(bytes);
const canonical=v=>JSON.stringify(v,(_,x)=>x && typeof x==='object' && !Array.isArray(x)
  ?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0)):x);
const records=[];
for(const world of worlds){
  const row=receipt.records.find(r=>r.world_id===world.world_id);
  assert.ok(row);
  const {provider,payment_key:key,binding}=row.outcome;
  assert.equal(binding.payer,world.payer);
  assert.equal(binding.currency,world.currency);
  assert.equal(binding.amount_minor,world.amount_minor);
  const account={id:key,bookingId:row.outcome.booking_receipt.booking_id,provider:'fake',intentRef:key,recipientPartyId:'fixture-seller',
    amount:{currency:binding.currency,amountMinor:binding.amount_minor},platformFee:{commissionMinor:0,taxMinor:0,payerFeeMinor:0},
    components:{serviceMinor:binding.amount_minor,taxMinor:0,tipMinor:0,payerFeeMinor:0}};
  for(const reversed of [false,true]){
    const ledger=createMemoryLedger();
    const events=reversed?[...provider.events].reverse():provider.events;
    let state=emptyPaymentEventState(),previous={capturedMinor:0,refundedMinor:0,feeCollectedMinor:0,feeRefundedMinor:0};
    for(let repeat=0;repeat<=world.duplicate_count;repeat++) for(const {body,signature} of events){
      assert.equal(createHmac('sha256','independent-provider-signing-key-01').update(canonical(body)).digest('hex'),signature);
      const raw=body.snapshot;
      assert.deepEqual(raw.binding,binding);
      assert.equal(body.payment_key,key);
      const at=new Date(raw.updated_s*1000).toISOString();
      const common={provider:'fake',endpoint:'platform',livemode:false,createdAt:at,accountRef:null,providerEventType:body.event_type};
      const intent=sampleIntent({intentRef:key,reference:{kind:'rent_buddy_booking',id:account.bookingId},
        amount:account.amount,components:account.components,platformFee:account.platformFee,state:raw.state==='AUTHORIZED'?'requires_capture':'succeeded',
        amountCapturableMinor:raw.authorized_minor,amountCapturedMinor:raw.captured_minor,amountRefundedMinor:raw.refunded_minor,updatedAt:at});
      state=applyPaymentEvent(state,{...common,providerEventId:body.event_id,body:{kind:'payment_intent',intent}}).state;
      for(const r of raw.refunds){
        const refund={refundRef:r.refund_key,intentRef:key,recipientRef:null,state:r.state==='CONFIRMED'?'succeeded':'pending',
          amount:{currency:binding.currency,amountMinor:r.amount_minor},fullyRefunded:raw.refunded_minor===binding.amount_minor,reason:'support_decision',livemode:false,platformFeeRefundedMinor:0,updatedAt:new Date(r.updated_s*1000).toISOString()};
        const applied=applyPaymentEvent(state,{...common,providerEventId:body.event_id+'/'+r.refund_key,body:{kind:'refund',refund}});
        assert.notEqual(applied.outcome,'ignored',JSON.stringify(applied.reason));
        state=applied.state;
      }
      const folded=state.intents.get(key);
      const next={...previous,capturedMinor:folded.amountCapturedMinor,refundedMinor:folded.amountRefundedMinor};
      for(const posting of planPaymentPostings(account,previous,next,at)){
        assert.equal(posting.currency,world.currency);
        assert.equal((await ledger.post(posting)).ok,true);
        assert.equal((await ledger.post(posting)).replayed,true);
      }
      previous=next;
    }
    const held=state.intents.get(key)?.amountCapturableMinor??0;
    const pending=[...state.refunds.values()].filter(r=>r.state==='pending').reduce((sum,r)=>sum+r.amount.amountMinor,0);
    const net=[...ledger.postings.values()].flatMap(p=>p.entries).filter(e=>e.account==='processor_clearing').reduce((sum,e)=>sum+e.amountMinor,0);
    const actual={exists:state.intents.has(key),held_minor:held,captured_minor:previous.capturedMinor,refunded_minor:previous.refundedMinor,
      refund_pending_minor:pending,net_spent_minor:net,encumbered_minor:net+held};
    for(const [k,v] of Object.entries(actual)) assert.equal(v,world.expectation[k],world.world_id+' '+k);
    records.push({world:world.world_id,reversed,currency:world.currency,...actual});
  }
}
assert.equal(records.length,96);
writeFileSync(outPath,JSON.stringify(records)+'\n');
console.log('48 reserved worlds, two delivery orders, all seven event and ledger projections matched.');
