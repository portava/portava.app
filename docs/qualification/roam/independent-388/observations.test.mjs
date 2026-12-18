import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iso, tick, hostView, detailReply, travelerView, unavailable } from './observations.mjs';
const row = { host:true, active:true, started:false, startsAt:iso(100), capacity:7, remaining:3,
  checkpoint:2, open:true, canRequest:true, waitlistEnabled:true, queue:[], mine:null };
test('preserves sub-tick deadlines and rejects unreadable time', () => {
  assert.equal(tick(iso(10.25)),10.25);
  assert.throws(()=>tick(null));
});
test('uses host order and seat counts independent of the model', () => {
  const view = hostView({...row,queue:[
    {bookerId:'b',state:'pending',party:3},{bookerId:'c',state:'waitlisted',party:1},
    {bookerId:'a',state:'pending',party:2}]},{a:'A',b:'B',c:'C'},10);
  assert.deepEqual([view.pending_queue,view.pending_seats,view.waitlist,view.occupied],[['B','A'],5,['C'],4]);
  assert.throws(()=>hostView({...row,queue:null},{},10));
  assert.throws(()=>hostView({...row,queue:[{state:'pending',bookerId:'unknown'}]},{},10));
});
test('uses reported status at the start boundary and does not infer a full ended outing', () => {
  assert.equal(detailReply(row,99).occurrence_status,'upcoming');
  assert.equal(detailReply(row,100).occurrence_status,'awaiting_host');
  assert.equal(detailReply({...row,started:true},100).occurrence_status,'happening');
  assert.equal(hostView({...row,active:false,remaining:0},{},200).occupied,unavailable);
});
test('traveler records retain their own revision and never promote an expired hold', () => {
  const mine = {party:3,state:'held',checkpoint:1,deadline:iso(13)};
  assert.deepEqual(travelerView({...row,mine},'B',10),
    {owner:'B',party:3,state:'held',accepted_checkpoint:1,deadline:13,seats:3,next_action:unavailable});
  assert.equal(travelerView({...row,mine:{...mine,state:'expired'}},'B',13).seats,0);
  assert.equal(travelerView(row,'B',10),null);
  assert.throws(()=>travelerView({},'B',10));
});
