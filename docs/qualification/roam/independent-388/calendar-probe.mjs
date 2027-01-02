// Synthetic calendar check. No independent inputs or expectations.
import assert from 'node:assert/strict';
import { journey } from './journey.mjs';
const a=journey();
try {
  const o={id:'park',hosts:['guide'],city:'Probe City',venue:'Lake',tag:'Walk',capacity:4,
    start:60,end:120,request_until:40,decision_until:50,meet_until:80,waitlist:true,late_admission:true};
  await a.setup({occurrences:[o],people:{pat:{},lee:{}}},{HOLD_CAP:6,RECONFIRM_CAP:10});
  const link={actor:'pat',occ:o.id,op:'link'};
  const act=async (op,args={})=>assert.deepEqual((await a.command({...link,op,...args})).outcome,'ok',op);
  const entry=async ()=>(await a.observe()).calendar.pat?.park;
  await a.advance(1);
  await a.crash(link);
  await act('link');
  const saved=await a.observe();
  assert.equal(saved.calendar.lee,undefined);
  assert.equal(saved.parties.park.pat,undefined);
  assert.deepEqual(saved.calendar.pat.park,{linked:true,confirmed:false,occurrence_status:'upcoming',
    needs_reconfirm:false,shown_checkpoint:1,accepted_checkpoint:null,party:null});
  await act('unlink',{actor:'lee'});
  await act('request',{key:'ask',party:2,checkpoint:1});
  assert.equal((await entry()).confirmed,false);
  await act('approve',{actor:'guide',target:'pat',key:'approve'});
  assert.equal((await entry()).confirmed,true);
  await act('move_meeting',{actor:'guide',key:'move',meet_until:85});
  await act('link');
  assert.deepEqual(await entry(),{linked:true,confirmed:false,occurrence_status:'upcoming',
    needs_reconfirm:true,shown_checkpoint:2,accepted_checkpoint:1,party:2});
  await act('accept_move',{key:'confirm',checkpoint:2,confirmed:true});
  assert.equal((await entry()).confirmed,true);
  await act('unlink');
  assert.equal(await entry(),undefined);
  assert.equal((await a.observe()).occurrences.park.occupied,2);
  await act('link');
  await a.advance(120);
  await a.restart();
  const ended=await entry();
  assert.equal(ended.occurrence_status,'ended');
  assert.equal(ended.confirmed,false);
  console.log('Private calendar, lost save, meeting move, unlink and expiry passed');
} finally {await a.teardown();}

// Withdraw the source independently of the link. The ordinary observation
// reads every outing and is intentionally unavailable once access is lost.
const { environment }=await import('./environment.mjs');
const { ordinary }=await import('./ordinary.mjs');
const { wireKey }=await import('./admission.mjs');
const env=await environment();
try {
  const outing={id:'arch',hosts:['host'],city:'Probe City',venue:'Arch',tag:'Walk',capacity:4,
    start:60,end:120,request_until:40,decision_until:50,meet_until:80,waitlist:true,late_admission:true};
  const actions=await ordinary(env,{occurrences:[outing]},{HOLD_CAP:6,RECONFIRM_CAP:10});
  const link={actor:'pat',occ:'arch',op:'link'};
  assert.equal((await actions.command(link)).outcome,'ok');
  const id=(...args)=>wireKey(JSON.stringify(args));
  const list=async ()=>env.send(id('person','pat'),'/roam/calendar',{action:'list'});
  assert.equal((await list()).body.items.length,1);
  await env.all('UPDATE posts SET sharing_disabled=true WHERE id=$1',[id('post','arch')]);
  assert.deepEqual((await list()).body,{items:[]});
  assert.equal((await actions.command(link)).reason,'unavailable');
  assert.equal((await actions.command({...link,op:'unlink'})).outcome,'ok');
  await env.all('UPDATE posts SET sharing_disabled=false WHERE id=$1',[id('post','arch')]);
  assert.deepEqual((await list()).body,{items:[]});
  console.log('Calendar hides withdrawn sharing and permits private removal');
} finally {await env.close();}
