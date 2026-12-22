#!/bin/sh
# From the candidate's artifacts/api-server, reuse its local fixture functions.
# Run beside the original fixture so relative imports resolve. No external database or provider.
set -eu
cd src/test
grep -q '^/\*\* The quote body' rentBuddyPaymentSlice.test.ts
# Logger workers inherit --input-type from stdin invocations and Node 24
# rejects that flag for file-based workers. Execute a private module instead.
module=$(node -e 'process.stdout.write("./.dispute-order-"+require("node:crypto").randomUUID()+".mts")')
(umask 077; set -C; : > "$module")
trap 'rm -f "$module"' EXIT
trap 'exit 1' INT TERM HUP
{
  sed '/^\/\*\* The quote body/,$d' rentBuddyPaymentSlice.test.ts
  cat <<'TS'
const mismatches = [];
for (const outcome of ['won','lost'] as const) {
  for (const reversed of [false,true]) {
    const w=world();
    const paymentId=await paidBooking(w);
    const payment=w.store.payments.get(paymentId)!;
    const dispute=w.fake.control.openDispute(payment.intentRef!);
    const resolved=w.fake.control.resolveDispute(dispute.disputeRef,outcome);
    assert.ok(Date.parse(resolved.updatedAt)>Date.parse(dispute.updatedAt));
    const queue=w.fake.control.webhooks.pending();
    assert.equal(queue.length,2);
    const order=queue.map(r=>r.index);
    if(reversed) order.reverse();
    const deliveries=await deliverAll(w,{order,duplicates:2});
    assert.ok(deliveries.every(s=>s===200));
    const state=w.store.payments.get(paymentId)?.state;
    const chargebacks=[...w.ledger.postings.values()].filter(row=>row.kind==='chargeback').length;
    const expected=outcome==='won'?'succeeded':'reversed';
    const match=state===expected && chargebacks===(outcome==='won'?0:1);
    console.log(JSON.stringify({outcome,order:reversed?'closed-first':'created-first',deliveries,state,expected,chargebacks,match}));
    if(!match)mismatches.push(outcome);
  }
}
assert.deepEqual(mismatches,[],'Final disposition must survive older deliveries');
TS
} > "$module"
node --import tsx/esm "$module"
