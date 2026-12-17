import assert from 'node:assert/strict';
import {readFileSync,realpathSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {setImmediate as pause} from 'node:timers/promises';
import {gateway} from './adapter.mjs';
import {startShare,stopShareSettled,expireShareSettled,getRecipientView}
  from '../../../artifacts/api-server/src/services/safeReturn/SafeReturnLiveShareService.ts';

const {Client}=createRequire(join(process.cwd(),'package.json'))('pg');
const [mode,lab,host]=process.argv.slice(2);
assert.ok(['current','proposed','reviewed'].includes(mode));
assert.match(host,/^\/private\/tmp\/rumazi-grants\.[a-zA-Z0-9]{8}$/);
assert.equal(realpathSync(host),host);
assert.equal(statSync(host).mode & 0o777,0o700);
assert.equal(process.env.DATABASE_URL,undefined);
const reviewed=mode==='reviewed', current=mode==='current';
const read = path => readFileSync(path,'utf8');
const ddl = read('src/migrations/0167_safety_ddl_reconcile.sql');
const original = suffix => read(join(lab,'work/proposal/one-open-grant-per-contact.'+suffix+'.sql'));
const digest = text => createHash('sha256').update(text).digest('hex');
assert.equal(digest(ddl),'4cb9954e839b7057f315b9e4f4baaa7c38db1498b270de422ec3bf123b7c8d21');
assert.equal(digest(original('up')),'a1c3cd303414551f69c6a180967d60257f754d08036a2365847c0374312994b9');
assert.equal(digest(original('down')),'570113ac922e553e40f1d9a9a5457e83c1d6f3b0ed9d5e45a7bbea561ba3d6b6');
const proposal = suffix => reviewed ? read(new URL('./reviewed.'+suffix+'.sql',import.meta.url)) : original(suffix);
const up = proposal('up'), down = proposal('down');
const sessions = [];
const log = (name,row) => console.log(JSON.stringify({mode,name,...row}));
const one = async (db,sql,args) => (await db.query(sql,args)).rows[0];
const rows = async (db,sql,args) => (await db.query(sql,args)).rows;
async function connect() {
  const db = new Client({host,port:5432,user:'postgres',database:'postgres',connectionTimeoutMillis:4000,statement_timeout:10000});
  await db.connect();
  sessions.push(db);
  const identity=await one(db,`select current_setting('data_directory') as dir, current_setting('listen_addresses') as listen,
    current_setting('server_version_num')::int as version, inet_server_addr() as addr, current_database() as db`);
  assert.equal(identity.dir,host+'/db');
  assert.equal(identity.listen,'');
  assert.equal(identity.addr,null);
  assert.equal(identity.db,'postgres');
  assert.equal(Math.floor(identity.version/10000),17);
  return db;
}
const uuid = n => 'a0000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [owner,friend,other,sid,contact,sid2,contact2,another,keyA,keyB]=Array.from({length:10},(_,i)=>uuid(i+1));
const defaultRequest={session:sid,actor:owner,contact,minutes:60,recipient:friend,key:keyA,previous:null};
let admin,a,b;
async function init() {
  admin=await connect(); a=await connect(); b=await connect();
  assert.equal(new Set(sessions.map(c=>c.processID)).size,3);
  log('runtime',{node:process.version,version:(await one(admin,'show server_version')).server_version,
    pids:sessions.map(c=>c.processID),ddl:digest(ddl),proposal:current?null:digest(up),socketOnly:true});
  await admin.query(`create role service_role nologin bypassrls; create role authenticated nologin; create role anon nologin;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.actor',true),'')::uuid$$;
    create function auth.role() returns text language sql stable as $$select current_user::text$$;
    grant usage on schema auth to public;
    create table feature_flags(flag text primary key,enabled boolean not null);
    insert into feature_flags values('safe_return_enabled',true),('safe_return_live_share_enabled',true);`);
  await admin.query(ddl);
  await admin.query(`grant select,insert,update,delete on all tables in schema public to service_role;
    grant select on safe_return_live_shares,safe_return_sessions,safe_return_contacts,safe_return_events to authenticated;
    insert into auth.users values('${owner}'),('${friend}'),('${other}');`);
  await admin.query(read('src/migrations/4360_safe_return_start_receipts.sql'));
  await admin.query(read('src/migrations/4361_safe_return_reviewed_start.sql'));
  await a.query('set role service_role'); await b.query('set role service_role');
  await reset();
}
async function reset() {
  await admin.query(`delete from safe_return_sessions;
    update feature_flags set enabled=true;
    insert into safe_return_sessions(id,user_id,status,live_share_enabled) values
      ('${sid}','${owner}','active',true),('${sid2}','${other}','missed',true);
    insert into safe_return_contacts(id,session_id,contact_user_id,can_receive_live_location) values
      ('${contact}','${sid}','${friend}',true),('${contact2}','${sid2}','${friend}',true),('${another}','${sid}','${other}',true)`);
}
async function issue(c, patch={}) {
  const r={...defaultRequest,...patch};
  if (current) {
    // Simulate an already checked request at the route's handoff to the actual writer.
    const value=await startShare(gateway(c),r.session,r.actor,r.recipient,r.contact,r.minutes);
    return {outcome:value?'ok':'failed',id:value?.id,recipient:value?.recipientUserId};
  }
  const args=[r.session,r.actor,r.contact,r.minutes];
  if (reviewed) args.push(r.recipient,r.key,r.previous);
  const query=`select outcome,(share).id as id,(share).recipient_user_id as recipient
    from safe_return_start_live_share(${args.map((_,i)=>'$'+(i+1)).join(',')})`;
  return one(c,query,args);
}
async function result() {
  const grants=await rows(admin,`select id,session_id,user_id,recipient_user_id,recipient_contact_id,status,
    started_at,expires_at,stopped_at from safe_return_live_shares order by started_at,id`);
  const events=await rows(admin,`select event_type,metadata->>'shareId' as grant,metadata->>'requestId' as request
    from safe_return_events order by created_at,ctid`);
  return {grants,events};
}
async function readable(grant, viewer) {
  const answer=await getRecipientView(gateway(a),grant,viewer);
  if (!answer.view) {assert.ok(['forbidden','stopped','expired','not_found'].includes(answer.error)); return false;}
  assert.equal(answer.view.shareId,grant);
  assert.equal(answer.view.approximateArea,'Test City, Fixture');
  return true;
}

// Hold the first writer open. Commit it only after observing the second
// blocked on its PID or finished independently. Never synchronize by delay.
async function ordered(first,second) {
  await a.query('begin');
  await b.query('begin');
  let pending;
  try {
    const x=await first(a);
    let settled=false;
    pending=second(b).then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
    const deadline=Date.now()+5000;
    let blocked=false;
    while(!settled) {
      blocked=(await one(admin,'select $1::int=any(pg_blocking_pids($2)) as wait',[a.processID,b.processID])).wait;
      if(blocked) break;
      if(Date.now()>deadline) throw new Error('No lock or completion observed');
      await pause();
    }
    await a.query('commit');
    const answer=await pending;
    if (answer.error) throw answer.error;
    await b.query('commit');
    return {x,y:answer.value,blocked};
  } catch (error) {
    await a.query('rollback');
    if(pending) await pending;
    await b.query('rollback');
    throw error;
  }
}

const failures=[];
let count=0;
function record(name,expected,observed,detail) {
  count++;
  let pass=true;
  try {assert.deepEqual(observed,expected);} catch {pass=false; failures.push(name);}
  log(name,{pass,expected,observed,...detail});
}
const started = data => data.events.filter(e=>e.event_type==='live_share_started');
const open = data => data.grants.filter(g=>g.status==='active');
async function pair(first,second,label,same) {
  await reset();
  const race=await ordered(db=>issue(db,{key:first}),db=>issue(db,{key:second}));
  const {x,y}=race;
  assert.ok(x.id);
  if(!current) assert.equal(race.blocked,true);
  const state=await result();
  const winner=open(state)[0];
  const winnerId=reviewed?x.id:y.id;
  if(!current) assert.equal(winner.id,winnerId);
  assert.ok(state.grants.every(g=>g.recipient_user_id===friend && g.user_id===owner && g.recipient_contact_id===contact));
  const visible=[];
  for (const row of state.grants) if(await readable(row.id,friend)) visible.push(row.id);
  const outsider=await readable(winner.id,other);
  const eventIds=started(state).map(e=>e.grant);
  if(reviewed) assert.equal(y.outcome,same?'replayed':'open_share');
  record(label,{active:1,readable:1,outsider:false,oneEventPerIssuedGrant:true,identity:true},{
    active:open(state).length,readable:visible.length,outsider,
    oneEventPerIssuedGrant:eventIds.length===state.grants.length && state.grants.every(g=>eventIds.includes(g.id)),
    identity:same ? x.id===y.id : true,
  },{race,state,visible});
}
async function retry() {
  await reset();
  const lost=await issue(a);
  const again=await issue(b);
  const before=await result();
  const stale=await stopShareSettled(gateway(a),lost.id,owner,sid);
  const stopped=await result();
  const late=await issue(b);
  const final=await result();
  const visible=await readable(lost.id,friend);
  record('lost answer, stop original, late retry',
    {sameId:true,grants:1,stopped:'ok',lateOpens:0,visible:false,originalEvents:1},
    {sameId:again.id===lost.id,grants:before.grants.length,stopped:stale.outcome,lateOpens:open(final).length,
      visible,originalEvents:started(final).length},{lost,again,before,stopped,late,final});

  await reset();
  const prior=await issue(a);
  const changed=await issue(b,{minutes:90});
  const original=await result();
  record('same request with changed minutes',{originalOnly:true,refused:true},{
    originalOnly:open(original).length===1 && open(original)[0].id===prior.id,refused:!changed.id,
  },{prior,changed,original});

  await reset();
  const old=await issue(a);
  const next=await issue(b,{key:keyB,previous:old.id});
  assert.ok(next.id && next.id!==old.id);
  const stop=await stopShareSettled(gateway(a),old.id,owner,sid);
  const replacement=await result();
  const oldVisible=await readable(old.id,friend),nextVisible=await readable(next.id,friend);
  const retryOld=await issue(a);
  const after=await result();
  record('stale stop and retry after reviewed replacement',
    {oldVisible:false,nextVisible:true,stop:'no_match',onlyReplacement:true,orderedEvents:true},
    {oldVisible,nextVisible,stop:stop.outcome,onlyReplacement:open(after).length===1 && open(after)[0].id===next.id,
      orderedEvents:replacement.events.map(e=>e.event_type+':'+e.grant).join(',')===
        ['live_share_started:'+old.id,'live_share_stopped:'+old.id,'live_share_started:'+next.id].join(',')},
    {old,next,replacement,retryOld,after});
}

const swaps=[
  ['session cancelled',`update safe_return_sessions set status='cancelled' where id='${sid}'`],
  ['session safe',`update safe_return_sessions set status='safe' where id='${sid}'`],
  ['session sharing disabled',`update safe_return_sessions set live_share_enabled=false where id='${sid}'`],
  ['sender changed',`update safe_return_sessions set user_id='${other}' where id='${sid}'`],
  ['recipient reassigned',`update safe_return_contacts set contact_user_id='${other}' where id='${contact}'`],
  ['permission withdrawn',`update safe_return_contacts set can_receive_live_location=false where id='${contact}'`],
  ['contact removed',`delete from safe_return_contacts where id='${contact}'`],
  ['contact moved',`update safe_return_contacts set session_id='${sid2}' where id='${contact}'`],
  ['flag withdrawn',`update feature_flags set enabled=false where flag='safe_return_live_share_enabled'`],
];
async function change(name,sql,startFirst) {
  await reset();
  // Both overlapping commands have already read the same reviewed contact.
  const reviewedRow=await one(b,`select s.user_id,c.contact_user_id from safe_return_sessions s
     join safe_return_contacts c on c.session_id=s.id where s.id=$1 and c.id=$2 and s.live_share_enabled
     and s.status='active' and c.can_receive_live_location`,[sid,contact]);
  assert.deepEqual(reviewedRow,{user_id:owner,contact_user_id:friend});
  const alter=async c=>{assert.equal((await c.query(sql)).rowCount,1); return 'changed';};
  const race=await ordered(...(startFirst?[issue,alter]:[alter,issue]));
  if(!current && (reviewed || name!=='flag withdrawn')) assert.equal(race.blocked,true,name);
  const start=startFirst?race.x:race.y;
  const state=await result();
  const views=[];
  // The flag gate is checked separately by the route. getRecipientView
  // enforces session and recipient rights independently of flag evaluation.
  if(start.id && name!=='flag withdrawn') {
    for (const user of [owner,friend,other]) if(await readable(start.id,user)) views.push(user);
  }
  if (startFirst) {assert.ok(start.id);assert.equal(start.recipient,friend);}
  record(name+(startFirst?' after start':' before start'),
    {committed:startFirst?1:0,views:[],correctRecipient:true},
    {committed:state.grants.length,views,correctRecipient:!start.id || start.recipient===friend},
    {race,state,reader:name==='flag withdrawn'?'route flag outside reader':'getRecipientView'});
}
async function retire(kind,startFirst) {
  await reset();
  const old=await issue(a);
  if (kind==='expiry') await admin.query("update safe_return_live_shares set expires_at=clock_timestamp()-interval '1 minute' where id=$1",[old.id]);
  const close=async db=>(kind==='expiry'? await expireShareSettled(gateway(db),old.id)
    :await stopShareSettled(gateway(db),old.id,owner,sid)).outcome;
  const replace=db=>issue(db,{key:keyB,previous:kind==='expiry'?null:old.id});
  const race=await ordered(...(startFirst?[replace,close]:[close,replace]));
  const start=startFirst?race.x:race.y;
  const status=startFirst?race.y:race.x;
  const state=await result();
  const prev=state.grants.find(g=>g.id===old.id);
  assert.equal(prev.status,kind==='expiry'?'expired':'stopped');
  if (!current && startFirst) assert.equal(status,'no_match');
  if (!startFirst) assert.equal(status,'ok');
  // A reviewed replacement can't overrule an intervening explicit stop.
  const shouldStart=startFirst || kind==='expiry';
  const anotherStop=await stopShareSettled(gateway(a),old.id,owner,sid);
  assert.equal(anotherStop.outcome,'no_match');
  record(kind+(startFirst?' after start':' before start'),
    {newGrant:shouldStart,active:Number(shouldStart),oldReadable:false,newReadable:shouldStart},
    {newGrant:!!start.id,active:open(state).length,oldReadable:await readable(old.id,friend),
      newReadable:start.id?await readable(start.id,friend):false},{race,state});
}

async function isolation() {
  await reset();
  const race=await ordered(issue,db=>issue(db,{actor:other,session:sid2,contact:contact2}));
  assert.equal(race.blocked,false);
  assert.ok(race.x.id && race.y.id && race.y.id!==race.x.id);
  const third=await issue(a,{recipient:other,contact:another,key:keyB});
  assert.ok(third.id);
  const state=await result();
  assert.equal(open(state).length,3);
  const wrongStop=await stopShareSettled(gateway(a),race.x.id,other,sid);
  const wrongSession=await stopShareSettled(gateway(b),race.x.id,owner,sid2);
  assert.equal(wrongStop.outcome,'no_match'); assert.equal(wrongSession.outcome,'no_match');
  assert.equal(await readable(race.x.id,other),false);
  assert.equal(await readable(race.y.id,owner),false);
  assert.equal(await readable(third.id,friend),false);
  assert.equal(await readable(third.id,other),true);
  record('independent sessions, two contacts and wrong stops',{active:3},{active:open(await result()).length},{race,state});
  if (!current) {
    const spoof=await issue(a,{actor:other,key:uuid(90)});
    assert.equal(spoof.outcome,'session_closed');
    for (const role of ['anon','authenticated']) {
      await b.query('set role '+role);
      await assert.rejects(issue(b),{code:'42501'});
    }
    await b.query('set role service_role');
    assert.deepEqual(await result(),state);
    record('function access and wrong sender',{denied:3},{denied:3},{spoof});
  }
}
async function catalog() {
  const functions=await rows(admin,`select p.oid::regprocedure::text as signature,prosecdef,proconfig,
    has_function_privilege('anon',p.oid,'execute') as anon,
    has_function_privilege('authenticated',p.oid,'execute') as authenticated,
    has_function_privilege('service_role',p.oid,'execute') as service
    from pg_proc p where proname='safe_return_start_live_share'`);
  const policies=await rows(admin,`select policyname,cmd,roles,qual from pg_policies
    where tablename='safe_return_live_shares' order by policyname`);
  const tables=await rows(admin,`select relname,relrowsecurity,relacl from pg_class where relname in
    ('safe_return_sessions','safe_return_live_shares','safe_return_contacts','safe_return_events') order by relname`);
  const indexes=await rows(admin,`select indexname,indexdef from pg_indexes where tablename in
     ('safe_return_live_shares','safe_return_events') order by indexname`);
  return {functions,policies,tables,indexes};
}
async function transitions() {
  await reset();
  const ids=[uuid(12),uuid(13),uuid(14)];
  const seed=`insert into safe_return_live_shares(id,session_id,user_id,recipient_user_id,recipient_contact_id,started_at,expires_at)
    values($1,$2,$3,$4,$5,clock_timestamp()-interval '1 hour',clock_timestamp()+interval '2 hours')`;
  for(const id of ids) await admin.query(seed,[id,sid,owner,friend,contact]);
  await admin.query("update safe_return_live_shares set started_at='2026-01-02T12:00:00Z' where id=any($1::uuid[])",[ids]);
  await admin.query("update safe_return_live_shares set started_at='2026-01-01T12:00:00Z' where id=$1",[ids[0]]);
  const orphan=uuid(16);
  await admin.query(seed,[orphan,sid,owner,friend,null]);
  const raw=await result(),base=await catalog();
  assert.equal(base.functions.length,0);
  assert.ok(base.tables.every(r=>r.relrowsecurity));
  assert.deepEqual(base.policies.map(p=>p.policyname),['srls_owner']);
  assert.equal(await readable(orphan,friend),false);
  if(current){log('base schema',{base});return;}
  const interrupt=async script=>{
    const sql=script.replace(/COMMIT;\s*$/i,'select 1/0;');
    assert.notEqual(sql,script);
    await assert.rejects(admin.query(sql),{code:'22012'});
    await admin.query('rollback');
  };
  await interrupt(up);
  assert.deepEqual(await catalog(),base);assert.deepEqual(await result(),raw);
  await admin.query(up);
  const applied=await catalog();
  assert.equal(applied.functions.length,1);
  const fn=applied.functions[0];
  assert.equal(fn.prosecdef,false); assert.equal(fn.service,true);
  assert.equal(fn.anon,false); assert.equal(fn.authenticated,false);
  assert.deepEqual(applied.policies,base.policies);assert.deepEqual(applied.tables,base.tables);
  const state=await result();
  assert.deepEqual(open(state).map(g=>g.id).sort(),[ids[2],orphan]);
  assert.ok(state.grants.filter(g=>g.status==='stopped').every(g=>g.stopped_at));
  assert.equal(await readable(ids[1],friend),false);
  assert.equal(await readable(ids[2],friend),true);
  await assert.rejects(admin.query(seed,[uuid(15),sid,owner,friend,contact]),{code:'23505'});
  const access=[];
  await b.query('set role authenticated');
  for (const actor of [owner,friend,other]) {
    await b.query("select set_config('fixture.actor',$1,false)",[actor]);
    const visible=await rows(b,'select id,status from safe_return_live_shares order by id');
    assert.equal(visible.length,actor===other?0:4);
    access.push({actor,visible});
    await assert.rejects(b.query('update safe_return_live_shares set status=\'active\' where id=$1',[ids[0]]),{code:'42501'});
  }
  await b.query('set role service_role');
  await interrupt(down);
  assert.deepEqual(await catalog(),applied);assert.deepEqual(await result(),state);
  await admin.query(down);
  assert.deepEqual(await catalog(),base);assert.deepEqual(await result(),state);
  await admin.query(up);
  assert.deepEqual(await catalog(),applied);assert.deepEqual(await result(),state);
  record('interrupted up/down, tied duplicates, orphan, RLS, rollback, reapplication',
    {kept:[ids[2],orphan]},{kept:open(state).map(g=>g.id).sort()},{base,applied,state,access});
}
async function timer() {
  await reset();
  await admin.query("update safe_return_sessions set status='pending' where id=$1",[sid]);
  await admin.query("update safe_return_sessions set status='active',timer_start_at=clock_timestamp() where id=$1",[sid]);
  const share=await issue(a);
  await a.query('select publish_safe_return_starts()');
  await b.query('select publish_safe_return_starts()');
  const receipt=await one(admin,`select r.published_event_id as id,e.event_type from safe_return_start_receipts r
    join safe_return_events e on e.id=r.published_event_id where r.session_id=$1`,[sid]);
  assert.equal(receipt.event_type,'session_started');
  const state=await result();
  assert.equal(state.events.filter(e=>e.event_type==='session_started').length,1);
  assert.ok(share.id);
  record('independent session start receipt',{timer:1},{timer:1},{receipt,state});
}

async function exercise() {
  await transitions();
  await pair(keyA,keyB,'concurrent A then B',false);
  await pair(keyB,keyA,'concurrent B then A',false);
  await pair(keyA,keyA,'concurrent identical request',true);
  await retry();
  for(const first of [true,false]) {
    for(const [label,sql] of swaps) await change(label,sql,first);
    for(const kind of ['stop','expiry']) await retire(kind,first);
  }
  await isolation();
  await timer();
  if(reviewed) await extra();
  log('summary',{count,failures});
  assert.deepEqual(failures,[]);
}

async function extra() {
  await reset();
  const first=await issue(a);
  const initial=await result();
  const replay=await issue(b);
  assert.equal(replay.id,first.id);
  assert.deepEqual(await result(),initial);
  const changedContact=await issue(a,{contact:another,recipient:other});
  const changedPrevious=await issue(b,{previous:first.id});
  assert.equal(changedContact.outcome,'request_changed');
  assert.equal(changedPrevious.outcome,'request_changed');
  for (const args of [{minutes:4},{minutes:241},{key:null}]) await assert.rejects(issue(b,args),{code:'22023'});
  assert.deepEqual(await result(),initial);
  record('changed terms and duration bounds',{unchanged:true},{unchanged:true},{initial,replay,changedContact,changedPrevious});

  // Dropped publication must undo the whole replacement, including the stop.
  await admin.query(`create function suppress_receipt() returns trigger language plpgsql as $$begin return null;end;$$;
    create trigger synthetic_drop before insert on safe_return_events for each row
      when (new.event_type='live_share_started') execute function suppress_receipt()`);
  const replacement={key:keyB,previous:first.id};
  await assert.rejects(issue(a,replacement),/Missing start receipt/);
  assert.deepEqual(await result(),initial);
  await admin.query('drop trigger synthetic_drop on safe_return_events');
  await a.query('begin');
  const interrupted=await issue(a,replacement);
  assert.ok(interrupted.id);
  assert.deepEqual(await result(),initial);
  await a.query('rollback');
  assert.deepEqual(await result(),initial);
  const retry=await issue(b,replacement);
  assert.ok(retry.id && retry.id!==interrupted.id);
  const settled=await result();
  assert.deepEqual(settled.events.map(e=>e.event_type),['live_share_started','live_share_stopped','live_share_started']);
  assert.deepEqual(open(settled).map(g=>g.id),[retry.id]);
  record('suppressed event and interrupted replacement rollback',{events:3},{events:settled.events.length},{interrupted,retry,settled});

  await admin.query(down);
  assert.deepEqual(await result(),settled);
  await admin.query(up);
  const ended=await issue(a);
  const same=await issue(b,replacement);
  assert.equal(ended.outcome,'ended');
  assert.equal(same.id,retry.id);
  assert.deepEqual(await result(),settled);
  record('populated rollback, reapply, original and replacement retry',{newGrantCount:0},{newGrantCount:0},{ended,same,settled});

  await admin.query("update safe_return_live_shares set expires_at=clock_timestamp()-interval '1 second' where id=$1",[retry.id]);
  const expired=await issue(a,replacement);
  assert.equal(expired.outcome,'ended');
  assert.equal((await result()).grants.length,2);
  const fresh=await issue(b,{key:uuid(43)});
  assert.ok(fresh.id && fresh.id!==retry.id);
  const state=await result();
  assert.deepEqual(state.events.slice(-2).map(e=>e.event_type),['live_share_expired','live_share_started']);
  record('expired replay never renews',{expired:'ended',active:[fresh.id]},
    {expired:expired.outcome,active:open(state).map(g=>g.id)},{state});

  await reset();
  const live=await issue(a);
  const duplicate=await ordered(db=>stopShareSettled(gateway(db),live.id,owner,sid),issue);
  assert.equal(duplicate.x.outcome,'ok');
  assert.equal(duplicate.y.outcome,'ended');
  assert.equal(duplicate.blocked,true);
  record('stop wins against in-flight replay',{active:0},{active:open(await result()).length},{duplicate});

  await reset();
  const pair=await ordered(db=>issue(db,{contact:another,recipient:other,key:uuid(72)}),issue);
  assert.ok(pair.x.id && pair.y.id && pair.x.id!==pair.y.id);
  assert.equal(pair.blocked,true);
  record('different contacts same session',{active:2},{active:open(await result()).length},{pair});

  await reset();
  const curr=await issue(a);
  const competed=await ordered(db=>issue(db,{key:keyB,previous:curr.id}),
    db=>issue(db,{key:uuid(46),previous:curr.id}));
  assert.equal(competed.x.outcome,'ok');
  assert.equal(competed.y.outcome,'grant_changed');
  const remaining=await result();
  record('two replacements reviewed the same predecessor',{active:[competed.x.id]},
    {active:open(remaining).map(g=>g.id)},{competed,remaining});

  await reset();
  await admin.query("update safe_return_contacts set contact_user_id=null where id=$1",[contact]);
  const refused=await issue(a);
  assert.equal(refused.outcome,'not_permitted');
  const external=await issue(a,{recipient:null});
  assert.ok(external.id);
  assert.equal(await readable(external.id,friend),false);
  record('detached identity cannot become the former recipient',{user:null},{user:external.recipient},{refused,external});

  await reset();
  await admin.query("update feature_flags set enabled=false where flag='safe_return_enabled'");
  assert.equal((await issue(a)).outcome,'not_enabled');
  await admin.query("delete from feature_flags where flag='safe_return_enabled'");
  assert.equal((await issue(a)).outcome,'not_enabled');
  record('disabled and missing parent flag',{active:0},{active:open(await result()).length},{});
}

async function main() {
  await init();
  await exercise();
}
try {await main();} catch (error) {
  console.error(error);process.exitCode=1;
} finally {
  await Promise.allSettled(sessions.map(client=>client.end()));
}
