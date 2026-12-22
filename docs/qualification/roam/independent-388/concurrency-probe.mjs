// Synthetic schedules only. Check the replies against the resulting HTTP views.
import assert from 'node:assert/strict';
import { journey } from './journey.mjs';

const actions=journey();
const occurrences=['pause','resize','leave','move','capacity'].map(id=>({
  id,hosts:['guide','helper'],city:'Concurrency City',venue:'Lake '+id,tag:'Walk',capacity:4,
  start:60,end:120,request_until:40,decision_until:50,meet_until:80,waitlist:true,late_admission:true,
}));
const request=(occ,actor)=>({op:'request',occ,actor,party:2,checkpoint:1,key:'ask-'+occ+actor});
const approve=(occ,target,actor='guide')=>({op:'approve',occ,actor,target,key:'approve-'+occ+target});
const reverse=process.argv.includes('--reverse');
async function race(...commands) {
  const replies=await actions.concurrent(reverse?[...commands].reverse():commands);
  if (reverse) replies.reverse();
  console.log(commands.map(c=>c.op).join('+'),replies.map(r=>r.reason??r.outcome));
  return replies;
}
try {
  await actions.setup({occurrences,people:{}},{HOLD_CAP:6,RECONFIRM_CAP:10});
  await actions.advance(1);
  for (const occ of ['resize','leave','move','capacity']) {
    const actors=occ==='capacity'?['a','b','c']:['a'];
    for (const actor of actors) assert.equal((await actions.command(request(occ,actor))).outcome,'ok');
  }
  const [joining,paused]=await race(request('pause','a'),{actor:'guide',op:'pause',occ:'pause'});
  assert.equal(paused.outcome,'ok');
  const [resized,sized]=await race(
    {op:'resize',occ:'resize',actor:'a',party:3,expect:2,checkpoint:1,confirmed:true,key:'size'},
    approve('resize','a'));
  assert.deepEqual([resized.outcome,sized.outcome].sort(),['ok','rejected']);
  const [accepted,left]=await race(approve('leave','a'),{op:'withdraw',actor:'a',occ:'leave',key:'leave'});
  assert.equal(left.outcome,'ok');
  const [approved,moved]=await race(approve('move','a'),
    {op:'move_meeting',actor:'guide',occ:'move',meet_until:78,key:'meeting'});
  assert.equal(moved.outcome,'ok');
  const votes=await race(approve('capacity','a'),approve('capacity','b','helper'),approve('capacity','c'));
  assert.deepEqual(votes.map(r=>r.reason??r.outcome).sort(),['no_whole_party_fit','ok','ok']);
  if (joining.outcome!=='ok') assert.equal(joining.reason,'closed');
  if (approved.outcome!=='ok') assert.equal(approved.reason,'stale_revision');
  if (accepted.outcome!=='ok') assert.equal(accepted.reason,'unavailable');
  if (sized.outcome!=='ok') assert.equal(sized.reason,'party_mismatch');
  if (resized.outcome!=='ok') assert.equal(resized.reason,'wrong_state');
  await actions.restart();
  const {occurrences:o,parties:p}=await actions.observe();
  assert.equal(o.pause.admission,'paused');
  assert.equal(o.pause.pending_seats,joining.outcome==='ok'?2:0);
  assert.equal(p.resize.a.party,resized.outcome==='ok'?3:2);
  assert.equal(o.resize.pending_seats,resized.outcome==='ok'?3:0);
  assert.equal(o.resize.occupied,sized.outcome==='ok'?2:0);
  assert.equal(o.leave.occupied,0);
  assert.equal(o.leave.pending_seats,0);
  assert.equal(p.leave.a.state,'withdrawn');
  assert.equal(o.move.checkpoint,2);
  assert.equal(p.move.a.state,approved.outcome==='ok'?'reconfirm':'pending');
  assert.equal(o.move.occupied,approved.outcome==='ok'?2:0);
  assert.equal(o.capacity.occupied,4);
  for (const [index,actor] of ['a','b','c'].entries())
    assert.equal(p.capacity[actor].seats,votes[index].outcome==='ok'?2:0);
  console.log('Synthetic concurrency checks passed',reverse?'reverse':'forward',accepted.outcome);
} finally { await actions.teardown(); }
