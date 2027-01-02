// Independent synthetic smoke test. No expected files or frozen inputs.
import assert from 'node:assert/strict';
import { journey } from './journey.mjs';
const actions=journey();
try {
  const o={id:'park',hosts:['guide','helper'],city:'Probe City',venue:'Lake',tag:'Walk',capacity:4,
    start:60,end:120,request_until:40,decision_until:50,meet_until:80,waitlist:true,late_admission:true};
  const second={...o,id:'hill',hosts:['max'],capacity:6,start:200,end:280,
    request_until:180,decision_until:190,meet_until:220,early:{file_from:120,file_until:150,release_at:155}};
  await actions.setup({occurrences:[o,second],people:{
    sam:{consent_early:true},lee:{consent_late:true},
  }},{HOLD_CAP:6,RECONFIRM_CAP:10});
  const request={actor:'pat',occ:o.id,op:'request',party:2,checkpoint:1,key:'pat-intent'};
  await actions.advance(1);
  await actions.crash(request,'before');
  assert.equal((await actions.observe()).occurrences.park.pending_seats,0);
  await actions.crash(request);
  assert.equal((await actions.observe()).occurrences.park.pending_seats,2);
  assert.equal((await actions.command(request)).outcome,'ok');
  assert.equal((await actions.command({...request,party:1})).reason,'key_conflict');
  assert.equal((await actions.command({actor:'helper',occ:o.id,op:'approve',target:'pat',key:'vote'})).outcome,'ok');
  assert.equal((await actions.observe()).occurrences.park.occupied,2);
  const replies=await actions.concurrent(['lee','sam'].map(actor=>({...request,actor,key:actor})));
  assert.deepEqual(replies.map(r=>r.outcome),['ok','ok']);
  assert.equal((await actions.observe()).occurrences.park.pending_seats,4);
  const approvals=await actions.concurrent(['lee','sam'].map(target=>({
    actor:target==='lee'?'guide':'helper',occ:o.id,op:'approve',target,key:'approve-'+target,
  })));
  assert.deepEqual(approvals.map(r=>r.outcome).sort(),['ok','rejected']);
  assert.equal(approvals.find(r=>r.outcome==='rejected').reason,'no_whole_party_fit');
  assert.equal((await actions.observe()).occurrences.park.occupied,4);
  await actions.advance(40);
  assert.equal((await actions.observe()).occurrences.park.admission,'closed');
  await assert.rejects(actions.advance(39),/backwards/);
  await actions.restart();
  assert.equal((await actions.command(request)).outcome,'ok');
  await actions.advance(50);
  assert.equal((await actions.observe()).occurrences.park.pending_seats,0);
  assert.equal((await actions.observe()).occurrences.park.occupied,4);
  const actor=['lee','sam'][approvals.findIndex(r=>r.outcome==='rejected')];
  const command=cmd=>actions.command({actor,...cmd});
  const host={actor:'max',occ:'hill'};
  assert.equal((await command({...host,op:'grant_backup'})).outcome,'ok');
  await actions.advance(120);
  await actions.restart();
  assert.equal((await actions.observe()).occurrences.park.status,'ended');
  const show={op:'show_backup',source:'park',opened:true};
  const set=(kind,value)=>command({op:'set_consent',kind,value});
  await set('early',false);
  await set('late',true);
  assert.deepEqual((await command(show)).options,[]);
  await set('early',true);
  await set('late',false);
  assert.deepEqual((await command(show)).options,[{target:'hill',party:2,revision:1}]);
  const file={actor,op:'file_backup',source:'park',target:'hill',revision:1,tapped:true,key:'ticket'};
  await assert.rejects(command({...file,tapped:false}),/tap flag/);
  await actions.crash(file);
  assert.equal((await actions.observe()).backups[0].status,'filed');
  assert.equal((await command(file)).backup_state,'filed');
  assert.equal((await actions.observe()).occurrences.hill.occupied,0);
  assert.equal((await actions.observe()).backups[0].status,'filed');
  await actions.advance(155);
  await actions.restart();
  const [released,requested]=await actions.concurrent([
    {...host,op:'release_backup',accept:[actor],key:'release'},
    {...request,occ:'hill',actor:'newcomer',key:'newcomer'},
  ]);
  assert.deepEqual(released.results,{[actor]:'approved'});
  assert.equal(requested.outcome,'ok');
  const duplicate={...request,occ:'hill',actor:'twin',key:'same-intent',party:1};
  const pair=await actions.concurrent([duplicate,{...duplicate}]);
  assert.deepEqual(pair.map(r=>r.outcome),['ok','ok']);
  assert.equal((await command(file)).backup_state,'approved');
  const final=await actions.observe();
  assert.equal(final.occurrences.hill.occupied,2);
  assert.equal(final.occurrences.hill.pending_seats,3);
  assert.equal(final.backups[0].status,'approved');
  console.log('Synthetic ordinary and early backup HTTP checks passed');
} finally {await actions.teardown();}
