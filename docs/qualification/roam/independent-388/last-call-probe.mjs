// Synthetic only. Real traveler-initiated panel and inbox, no external sends.
import assert from 'node:assert/strict';
import { journey } from './journey.mjs';
const actions=journey();
try {
  const source={id:'lake',hosts:['guide'],city:'Probe City',venue:'Park',tag:'Walk',capacity:2,
    start:60,end:120,request_until:40,decision_until:50,meet_until:80,waitlist:true,late_admission:true};
  const target={...source,id:'hill',capacity:8,start:150,end:230,request_until:135,
    decision_until:140,meet_until:160,lastcall:{send_from:170,send_until:180,offer_cap:181,
      priority_end:181,host_delay:1,entry_min:3,checkin_close:190,pending_seconds:300}};
  const guests=['jo','kai','lee','ren','noa','ash'];
  await actions.setup({occurrences:[source,target],people:Object.fromEntries(guests.map(a=>[a,{consent_late:a==='jo',consent_early:true}]))},
    {HOLD_CAP:6,RECONFIRM_CAP:10,LASTCALL_WALKUP_BUFFER:1,LASTCALL_OFFER_TTL:6});
  const run=(op,fields)=>actions.command({op,occ:'hill',...fields});
  await actions.advance(1);
  for (const actor of ['pat',...guests])
    assert.equal((await run('request',{occ:'lake',actor,party:2,checkpoint:1,key:'join-'+actor})).outcome,'ok');
  for (const actor of ['pat',...guests]) {
    const result=await run('approve',{actor:'guide',occ:'lake',target:actor,key:'approve-'+actor});
    if (actor==='pat') assert.equal(result.outcome,'ok');
    else assert.equal(result.reason,'no_whole_party_fit');
  }
  assert.equal((await run('request',{actor:'group',party:6,checkpoint:1,key:'group'})).outcome,'ok');
  assert.equal((await run('approve',{actor:'guide',target:'group',key:'six'})).outcome,'ok');
  assert.equal((await run('lastcall_release',{actor:'guide'})).outcome,'ok');
  await actions.advance(145);
  assert.equal((await run('start',{actor:'guide',key:'early'})).reason,'unavailable');
  await actions.advance(150);
  assert.equal((await run('start',{actor:'guide'})).outcome,'ok');
  const issue=async (op='lastcall_issue')=>(await run(op,{})).issued;
  assert.deepEqual(await issue(),[]);
  await actions.advance(170);
  const panel=actor=>run('open_last_panel',{actor,source:'lake'});
  const bulletin=(minimum,all_entry_routes)=>run('set_entry_minimum',{minimum,all_entry_routes});
  const dispatch=owner=>({owner,op:'lastcall_dispatch',occ:'hill'});
  const revoke=actor=>run('set_consent',{actor,kind:'late',value:false});
  const allow=actor=>run('set_consent',{actor,kind:'late',value:true});
  // Two free seats minus the walk-up buffer cannot admit the denied pair.
  assert.equal((await actions.observe()).occurrences.hill.occupied,6);
  assert.deepEqual(await issue(),[]);
  assert.equal((await run('withdraw',{actor:'group',key:'leave'})).outcome,'ok');
  assert.equal((await bulletin(9,true)).outcome,'ok');
  assert.deepEqual(await issue(),[]);
  assert.deepEqual((await panel('jo')).targets,[]);
  assert.equal((await bulletin(8,true)).outcome,'ok');
  assert.deepEqual(await issue('race_issuers'),['jo']);
  assert.deepEqual(await issue(),[]);
  assert.deepEqual((await panel('jo')).targets,['hill']);
  assert.equal((await actions.observe()).offers.length,1);
  const preview=await run('offer_open',{actor:'jo',owner:'jo'});
  assert.equal(preview.expires,176);
  assert.equal(preview.party,2);
  assert.equal((await run('offer_open',{actor:'kai',owner:'jo'})).reason,'unavailable');
  await actions.crash(dispatch('jo'),'after');
  const count=async owner=>(await actions.observe()).offers.find(o=>o.owner===owner).provider_acceptances;
  assert.equal(await count('jo'),1);
  await revoke('jo');
  await actions.advance(171);
  assert.deepEqual(await actions.command(dispatch('jo')),{outcome:'ok',job:'accepted',provider_acceptances:1});
  assert.equal((await run('offer_request',{actor:'jo',owner:'jo',key:'revoked'})).outcome,'rejected');
  assert.equal((await bulletin(9,false)).outcome,'ok');
  await allow('kai');
  assert.deepEqual((await panel('kai')).targets,['hill']);
  await actions.crash(dispatch('kai'),'before');
  assert.equal(await count('kai'),0);
  await revoke('kai');
  await actions.advance(172);
  assert.deepEqual(await actions.command(dispatch('kai')),{outcome:'ok',job:'suppressed',provider_acceptances:0});
  await allow('lee');
  assert.deepEqual((await panel('lee')).targets,['hill']);
  assert.deepEqual(await actions.command(dispatch('lee')),{outcome:'ok',job:'accepted',provider_acceptances:1});
  assert.equal((await actions.observe()).occurrences.hill.occupied,0);
  assert.equal((await run('offer_request',{actor:'lee',owner:'lee',key:'apply'})).membership_state,'pending');
  assert.equal((await actions.observe()).occurrences.hill.pending_seats,2);
  await allow('ren');
  assert.deepEqual((await panel('ren')).targets,['hill']);
  assert.equal((await run('offer_open',{actor:'ren',owner:'ren'})).expires,178);
  await actions.advance(178);
  assert.deepEqual(await actions.command(dispatch('ren')),{outcome:'ok',job:'suppressed',provider_acceptances:0});
  assert.equal((await run('offer_request',{actor:'ren',owner:'ren',key:'expired'})).reason,'offer_invalid');
  assert.equal((await run('approve',{actor:'guide',target:'lee',key:'too-soon'})).outcome,'rejected');
  await actions.advance(179);
  await allow('noa');
  assert.deepEqual(await issue(),['noa']);
  assert.equal((await run('offer_open',{actor:'noa',owner:'noa'})).expires,181);
  await actions.advance(180);
  await allow('ash');
  assert.deepEqual(await issue(),[]);
  assert.deepEqual(await actions.command(dispatch('noa')),{outcome:'ok',job:'suppressed',provider_acceptances:0});
  assert.equal((await run('offer_open',{actor:'noa',owner:'noa'})).expires,181);
  await actions.advance(181);
  assert.equal((await run('approve',{actor:'guide',target:'lee',key:'final'})).outcome,'ok');
  assert.equal((await actions.observe()).occurrences.hill.occupied,2);
  assert.equal((await run('check_in',{actor:'lee',key:'arrived'})).outcome,'ok');
  assert.equal(await count('jo'),1);
  console.log('Last-call inbox, lease recovery, consent and entry checks passed');
} finally {await actions.teardown();}
