import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {readFileSync,realpathSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {setImmediate as pause} from 'node:timers/promises';
const {Client}=createRequire(join(process.cwd(),'package.json'))('pg');
const host = process.argv[2];
assert.match(host,/^\/private\/tmp\/rumazi-deletion\.[a-zA-Z0-9]{8}$/);
assert.equal(realpathSync(host),host);
assert.equal(statSync(host).mode & 0o777,0o700);
assert.equal(process.env.DATABASE_URL,undefined);
const read = path => readFileSync(path,'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
const sessions = [];
const log = (name,row) => console.log(JSON.stringify({name,...row}));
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

const up=read('src/migrations/4365_account_deletion_transition.sql');
const down=read(new URL('./reviewed.down.sql',import.meta.url));
const baseline=read('baseline/20260819_baseline_structure.sql');
const subject=uuid(1), staff=uuid(2), stranger=uuid(3);
const signature='public.account_deletion_transition(text,uuid,uuid,timestamptz,timestamptz,uuid,uuid)';
const history=[
  '2073_account_deletion_worker_flag.sql',
  '2178_deletion_status_check_converge.sql','2140_deletion_receipt.sql','4002_user_deletion_execution_lease_codified.sql',
];
const overrides=JSON.parse(read('src/migrations/ORDER_OVERRIDES.json'));
assert.ok(Object.values(overrides).some(list=>Array.isArray(list)&&list.some(r=>r?.move===history[2]&&r?.after===history[1])));
let control, a, b, c, checks=0;
const check=(name,detail={})=>{checks++;log(name,{...detail,result:'pass'});};
const table='public.user_deletion_requests';
const snapshot=async (id=subject)=>one(control,`select deletion_request_id as id,user_id,status,receipt_code,
    requested_at::text as requested, scheduled_at::text as due, execution_token as token
    from ${table} where user_id=$1`,[id]);
const transition=async (db,action,review={},token=null,admin=null,id=subject)=>
  (await one(db,'select public.account_deletion_transition($1,$2,$3,$4,$5,$6,$7) as value',
    [action,id,review.id??null,review.requested??null,review.due??null,token,admin])).value;
async function setup() {
  control=await connect(); a=await connect(); b=await connect(); c=await connect();
  assert.equal(new Set(sessions.map(s=>s.processID)).size,4);
  log('isolation',{version:(await one(control,'show server_version')).server_version,
    independentConnections:sessions.length,network:false,baseline:digest(baseline),proposal:digest(up),rollback:digest(down)});
  await control.query(`create role service_role nologin bypassrls; create role anon nologin; create role authenticated nologin;
    create table public.profiles(id uuid primary key,account_status text not null,role text not null,handle text,
      username text,display_name text,name text,full_name text,bio text,avatar_url text,cover_photo_url text,home_city text,
      home_country text,current_city text);
    create table public.fixture_effects(subject uuid, effect text);`);
  for(const name of ['feature_flags','user_deletion_requests','user_account_states','profile_privacy_settings']){
    const start=baseline.indexOf('CREATE TABLE public.'+name+' (');
    assert.ok(start>0);
    await control.query(baseline.slice(start,baseline.indexOf('\n);',start)+3));
  }
  await control.query(`alter table feature_flags add primary key(flag);
    alter table user_deletion_requests add primary key(user_id);
    alter table user_account_states add unique(user_id,state);
    alter table profile_privacy_settings add primary key(user_id);
    alter table user_deletion_requests enable row level security;
    grant select,insert,update,delete on all tables in schema public to service_role;`);
  for(const name of history){
    const ddl=read('src/migrations/'+name);
    await control.query(ddl); log('migration',{name,hash:digest(ddl)});
  }
  await control.query("insert into profiles values($1,'active','user'),($2,'active','admin'),($3,'active','user')",
    [subject,staff,stranger]);
  for(const db of [a,b,c]) await db.query('set role service_role');
  // A concrete control with the old user-only selection and upsert.
  await a.query("insert into user_deletion_requests(user_id,scheduled_at) values($1,now())",[subject]);
  const old=await snapshot();
  await b.query("update user_deletion_requests set status='cancelled' where user_id=$1",[subject]);
  await b.query(`insert into user_deletion_requests(user_id,scheduled_at) values($1,now()+interval '30 days')
    on conflict(user_id) do update set status='pending',scheduled_at=excluded.scheduled_at,requested_at=excluded.requested_at`,[subject]);
  const newer=await snapshot();
  assert.equal(newer.id,old.id); assert.notEqual(newer.due,old.due);
  const affected=await a.query(`update user_deletion_requests set status='completed',user_id=null where user_id=$1 returning deletion_request_id`,[subject]);
  assert.equal(affected.rowCount,1);
  log('legacy user-only completion reached the replacement',{staleWrites:affected.rowCount,externalEffects:0});
  await control.query('truncate user_deletion_requests');
  await control.query(up);
  for(const role of ['service_role','anon','authenticated']) {
    const privilege=await one(control,"select has_function_privilege($1,$2,'execute') as permitted",[role,signature]);
    assert.equal(privilege.permitted,role==='service_role');
  }
  check('service execution only');
}
async function ordered(first,second) {
  await a.query('begin');
  let pending;
  try {
    const x=await first(a);
    pending=second(b);
    const until=Date.now()+4000;
    while(!(await one(control,'select $1::int=any(pg_blocking_pids($2)) as blocked',[a.processID,b.processID])).blocked) {
      assert.ok(Date.now()<until,'second session did not wait on first'); await pause();
    }
    await a.query('commit');
    return [x,await pending];
  } finally {
    await a.query('rollback'); await pending?.catch(()=>{});
  }
}
async function verify(){
  const schedule=()=>transition(a,'schedule');
  const first=await schedule();
  assert.equal(first.state,'scheduled');
  const original=await snapshot();
  assert.equal(first.request,original.id);
  assert.equal(Date.parse(original.due)-Date.parse(original.requested),30*86400000);
  assert.equal((await schedule()).request,original.id);
  assert.deepEqual(await snapshot(),original);
  check('30 day hold and idempotent repeat');
  assert.equal((await transition(b,'reserve',original)).state,'disabled');
  await control.query("update feature_flags set enabled=true where flag='account_deletion_worker_enabled'");
  assert.equal((await transition(b,'reserve',original)).state,'early');
  assert.equal((await transition(b,'reserve',original,null,stranger)).state,'denied');
  check('no early scheduled or unauthorized manual claim');
  const manual=await transition(a,'reserve',original,null,staff);
  assert.equal(manual.state,'reserved');
  await control.query("update profiles set role='user' where id=$1",[staff]);
  assert.equal((await transition(a,'begin',original,manual.token,staff)).state,'denied');
  await control.query("update profiles set role='admin' where id=$1",[staff]);
  check('revoked admin cannot start a reservation');
  const [cancelled,late]=await ordered(db=>transition(db,'cancel',original),
    db=>transition(db,'begin',original,manual.token,staff));
  assert.deepEqual([cancelled.state,late.state],['cancelled','changed']);
  check('cancel beats manual start',{effects:0});
  const next=await schedule();
  const replacement=await snapshot();
  assert.notEqual(next.request,original.id); assert.notEqual(original.receipt_code,replacement.receipt_code);
  assert.equal((await transition(c,'begin',original,manual.token,staff)).state,'changed');
  assert.equal((await transition(b,'reactivate',original)).state,'changed');
  assert.deepEqual(await snapshot(),replacement);
  const historyRow=await one(control,'select user_id,status,receipt_code from user_deletion_requests where deletion_request_id=$1',[original.id]);
  assert.deepEqual(historyRow,{user_id:null,status:'cancelled',receipt_code:original.receipt_code});
  check('new cycle and historical receipt survive stale start and reactivation');
  assert.equal((await transition(b,'reactivate',replacement)).state,'reactivated');
  assert.equal((await one(control,'select account_status from profiles where id=$1',[subject])).account_status,'active');
  check('reactivation restores the correct subject');
}
try {
  if(process.argv[3]) {
    await interrupted(process.argv[3],process.argv[4]);
  } else {
    await setup(); await verify(); await races();
    const migration=read('src/migrations/4366_account_deletion_receipt_recovery.sql');
    await control.query(migration);
    log('recovery migration',{hash:digest(migration)});
    await appRace();
    await restart();
    log('verified',{checks});
  }
} finally { await Promise.allSettled(sessions.map(s=>s.end())); }

async function abandonReserved(review) {
  await control.query("update user_deletion_requests set execution_lease_expires_at=clock_timestamp()-interval '1 second' where deletion_request_id=$1 and status='pending'",[review.id]);
}
async function races() {
  const schedule=async(id=subject)=>{
    assert.equal((await transition(a,'schedule',{},null,null,id)).state,'scheduled');
    return snapshot(id);
  };
  const due=async (id=subject)=>{
    await schedule(id);
    await control.query("update user_deletion_requests set requested_at=now()-interval '31 days', scheduled_at=now()-interval '1 day' where user_id=$1",[id]);
    return snapshot(id);
  };
  const cancel=async (review)=>assert.equal((await transition(a,'cancel',review)).state,'cancelled');
  const before=await due();
  const hold=await transition(a,'reserve',before);
  assert.equal(hold.state,'reserved');
  await control.query("update feature_flags set enabled=false where flag='account_deletion_worker_enabled'");
  assert.equal((await transition(a,'begin',before,hold.token)).state,'disabled');
  await control.query("update feature_flags set enabled=true where flag='account_deletion_worker_enabled'");
  check('synthetic kill switch changed after reservation',{effects:0});
  const [restored,retired]=await ordered(db=>transition(db,'reactivate',before),
    db=>transition(db,'begin',before,hold.token));
  assert.deepEqual([restored.state,retired.state],['reactivated','changed']);
  check('reactivation wins over a scheduler that already read and reserved',{effects:0});
  const newer=await due();
  assert.equal((await transition(b,'reserve',before)).state,'changed');
  assert.equal((await transition(b,'reserve',{...newer,due:before.due})).state,'changed');
  assert.equal((await transition(c,'reserve',newer,null,null,stranger)).state,'changed');
  assert.deepEqual(await snapshot(),newer);
  check('old request, changed timing and wrong subject refused');
  const [winner,loser]=await ordered(db=>transition(db,'reserve',newer),db=>transition(db,'reserve',newer,null,staff));
  assert.deepEqual([winner.state,loser.state],['reserved','busy']);
  assert.equal((await transition(c,'reserve',newer)).state,'busy');
  assert.equal((await transition(b,'begin',newer,winner.token,staff)).state,'expired');
  check('scheduled reservation wins over a competing manual and internal claim');
  await abandonReserved(newer);
  assert.equal((await transition(a,'begin',newer,winner.token)).state,'expired');
  const next=await transition(b,'reserve',newer);
  assert.equal(next.state,'reserved'); assert.notEqual(next.token,winner.token);
  assert.equal((await transition(a,'begin',newer,winner.token)).state,'expired');
  check('pre-start crash and expired owner returning after takeover',{effects:0});
  await cancel(newer);

  const untouched=await schedule(stranger);
  for (const kind of ['cancel','reactivate']) {
    const current=await due();
    const barrier=await transition(c,'reserve',current);
    const [started,late]=await ordered(db=>transition(db,'begin',current,barrier.token),
      db=>transition(db,kind,current));
    assert.deepEqual([started.state,late.state],['executing','in_progress']);
    assert.equal((await transition(c,'begin',current,barrier.token)).state,'in_progress');
    assert.equal((await transition(c,'schedule')).state,'in_progress');
    assert.equal((await one(control,'select account_status from profiles where id=$1',[subject])).account_status,'deactivated');
    const privacy=await one(control,'select allow_profile_discovery from profile_privacy_settings where user_id=$1',[subject]);
    assert.equal(privacy.allow_profile_discovery,false);
    await control.query("update user_deletion_requests set execution_started_at=now()-interval '2 minutes', execution_lease_expires_at=now()-interval '1 minute' where user_id=$1",[subject]);
    assert.equal((await transition(c,'reserve',current)).state,'in_progress');
    assert.equal((await transition(c,kind,current)).state,'in_progress');
    assert.deepEqual(await snapshot(stranger),untouched);
    await assert.rejects(control.query(down),/Reconcile outstanding deletion claims/);
    await control.query('rollback');
    assert.equal((await snapshot()).status,'executing');
    check('irreversible start beats '+kind+' and refuses lease theft or rollback',{startPermits:1});
    // Synthetic owners here have no real side effects. Reset only this subject for the next independent interleaving.
    await control.query("delete from user_deletion_requests where user_id=$1",[subject]);
    await control.query("update profiles set account_status='active' where id=$1",[subject]);
  }
  await control.query("alter table profile_privacy_settings add constraint injected_failure check (allow_profile_discovery or user_id<>'"+subject+"') not valid");
  await assert.rejects(schedule(),/injected_failure/);
  assert.equal(await snapshot(),undefined);
  assert.equal((await one(control,'select account_status from profiles where id=$1',[subject])).account_status,'active');
  await control.query("alter table profile_privacy_settings drop constraint injected_failure");
  check('failed visibility update rolls back the new request and the primary status');
  const pending=await schedule();
  await control.query("alter table profile_privacy_settings add constraint injected_restore check (not allow_profile_discovery) not valid");
  await assert.rejects(transition(b,'cancel',pending),/injected_restore/);
  assert.deepEqual(await snapshot(),pending);
  assert.equal((await one(control,'select account_status from profiles where id=$1',[subject])).account_status,'deactivated');
  await control.query("alter table profile_privacy_settings drop constraint injected_restore");
  check('failed visibility restore rolls back cancellation and activation');
  const prior=await rows(control,"select * from user_deletion_requests order by deletion_request_id");
  await control.query(down);
  assert.equal((await one(control,'select to_regprocedure($1) as name',[signature])).name,null);
  assert.deepEqual(await rows(control,"select * from user_deletion_requests order by deletion_request_id"),prior);
  await control.query(up);
  assert.deepEqual(await snapshot(),pending);
  check('populated rollback and reapply preserve pending and historical rows');
  await cancel(pending);
  // Test-only clock substitution in this isolated DB, restored immediately after the equality cases.
  assert.equal(up.split('clock_timestamp()').length,3);
  const controlled=up.replaceAll('clock_timestamp()', "current_setting('fixture.deletion_now')::timestamptz");
  await control.query(controlled);
  const setTime=async at=>a.query("select set_config('fixture.deletion_now',$1,false)",[at]);
  await setTime("2026-02-01T00:00:00Z");
  const exact=await schedule();
  await setTime("2026-03-02T23:59:59.999999Z");
  assert.equal((await transition(a,'reserve',exact)).state,'early');
  await setTime("2026-03-03T00:00:00Z");
  const onTime=await transition(a,'reserve',exact);
  assert.equal(onTime.state,'reserved');
  await setTime("2026-03-03T00:00:59.999999Z");
  assert.equal((await transition(a,'reserve',exact)).state,'busy');
  await setTime("2026-03-03T00:01:00Z");
  assert.equal((await transition(a,'begin',exact,onTime.token)).state,'expired');
  const later=await transition(a,'reserve',exact);
  assert.equal(later.state,'reserved'); assert.notEqual(later.token,onTime.token);
  await cancel(exact);
  check('fixture clock one microsecond before due, exact due, after due and exact lease expiry');
  const identical=await schedule();
  await cancel(identical);
  const clone=await schedule();
  assert.equal(identical.requested,clone.requested);assert.equal(identical.due,clone.due);
  assert.notEqual(identical.id,clone.id);
  assert.equal((await transition(a,'reserve',identical,null,staff)).state,'changed');
  assert.deepEqual(await snapshot(),clone);
  check('distinct cycles with identical timestamps');
  await control.query(up);
  await cancel(clone);
}

async function appRace() {
  // The actual TS owner and HTTP suite's canonical media fixture. Only the
  // request relation and RPC cross the adapter into the private cluster.
  globalThis.fetch=async()=>{throw Error('No network transport allowed');};
  const {executeAccountDeletion}=await import('../../../artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts');
  const {changeDeletionHold,reviewedRequest}=await import('../../../artifacts/api-server/src/services/accountDeletion/deletionRequests.ts');
  const fixtures=await Promise.all([a,b,c].map(db=>appFixture(db,subject,'race')));
  const [owner]=fixtures;
  assert.equal((await changeDeletionHold(owner.client,'schedule',subject)).state,'scheduled');
  assert.equal((await changeDeletionHold(owner.client,'cancel',subject)).state,'cancelled');
  assert.equal((await changeDeletionHold(owner.client,'schedule',subject)).state,'scheduled');
  assert.equal((await changeDeletionHold(owner.client,'reactivate',subject)).state,'reactivated');
  assert.equal((await changeDeletionHold(owner.client,'schedule',subject)).state,'scheduled');
  check('app scheduling, cancellation and reactivation through real transition SQL');
  await control.query("update user_deletion_requests set requested_at=now()-interval '31 days', scheduled_at=now()-interval '1 day' where user_id=$1",[subject]);
  const initial=await snapshot();
  const review=reviewedRequest({deletion_request_id:initial.id,requested_at:initial.requested,scheduled_at:initial.due});
  // Hold all 3 sessions at the profile lock and prove they are queued there.
  await control.query('begin');
  await control.query('select id from profiles where id=$1 for update',[subject]);
  const replies=Promise.all(fixtures.map((f,i)=>executeAccountDeletion(f.client,subject,{actorId:i===0?staff:null,review})));
  try {
    const deadline=Date.now()+5000;
    while ((await one(control,`select count(*)::int as n from pg_stat_activity
        where pid=any($1) and cardinality(pg_blocking_pids(pid))>0`,[[a.processID,b.processID,c.processID]])).n!==3){
      assert.ok(Date.now()<deadline,'not all 3 application claims blocked');await pause();
    }
  } finally { await control.query('commit'); }
  const results=await replies;
  const successful=results.filter(r=>r.ok);
  const refused=results.filter(r=>!r.ok && r.steps.length===1&&r.steps[0].step==='claim_deletion_request');
  assert.equal(successful.length,1,JSON.stringify(results.map(r=>r.steps.filter(s=>!s.ok))));
  assert.equal(refused.length,2);
  const authCalls=fixtures.flatMap(f=>f.state.authDeleted).length;
  const storageCalls=fixtures.flatMap(f=>f.state.operations).filter(op=>op.action==='remove').length;
  assert.equal(authCalls,1);assert.equal(storageCalls,1);
  const receipt=await one(control,'select * from user_deletion_requests where deletion_request_id=$1',[initial.id]);
  assert.equal(receipt.receipt_code,initial.receipt_code);
  assert.equal(receipt.status,'completed');
  for(const field of ['user_id','execution_token','executed_by','execution_started_at','execution_lease_expires_at'])assert.equal(receipt[field],null);
  for(const same of ['deleted_counts','tombstoned_counts'])assert.deepEqual(receipt[same],successful[0][same==='deleted_counts'?'deletedCounts':'tombstonedCounts']);
  assert.equal((await executeAccountDeletion(owner.client,subject,{actorId:staff,review})).ok,false);
  assert.equal(fixtures.flatMap(f=>f.state.authDeleted).length,1);
  check('concurrent manual and two scheduled service calls, one anonymous receipt and stale retry',
    {successful:successful.length,refused:refused.length,authCalls,storageCalls});
}

async function appFixture(db,subject,mode) {
  const {accountMediaFixture,source}=await import('../../../artifacts/api-server/src/test/helpers/accountMediaDeletionFixture.ts');

  const f=accountMediaFixture({feature_flags:[{flag:'account_deletion_worker_enabled',enabled:true}],profiles:[{id:subject,account_status:'deactivated'}],media_assets:mode==='restart'?[]:[source(subject,subject)]});
  f.state.before=async op=>{
    if(mode!=='race'&&(op.action==='remove'||op.table==='auth.users')){
      const effect=op.action==='remove'?'storage':'auth';
      await db.query("insert into fixture_effects values($1,$2)",[subject,effect]);
      if(effect===mode) process.exit(71); // stop between acceptance and the response
    }
    if(op.table==='auth.users')return {data:{user:{id:subject}},error:null};
    if(op.table==='profiles'&&op.action==='update'&&op.values.account_status==='deleted'){
      const fields=Object.keys(op.values).map((field,i)=>{
        assert.match(field,/^[a-z_]+$/); return field+'=$'+(i+2);
      });
      const r=await db.query('update profiles set '+fields.join(',')+' where id=$1',[subject,...Object.values(op.values)]);
      assert.equal(r.rowCount,1);
    }
    if(op.table==='account_deletion_auth_checkpoint'){
      const v=op.values;
      const row=await one(db,'select public.account_deletion_auth_checkpoint($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as data',
        [v.p_action,v.p_user,v.p_request,v.p_requested,v.p_due,v.p_claim,v.p_policy,v.p_worker,v.p_deleted,v.p_tombstoned,v.p_check_after]);
      if(mode==='prepare'&&v.p_action==='prepare'&&row.data.state==='prepared')process.exit(71);
      return {data:row.data,error:null};
    }
    if(op.table==='account_deletion_auth_due'){
      const row=await one(db,'select public.account_deletion_auth_due($1,$2) as data',[op.values.p_policy,op.values.p_worker]);
      return {data:row.data,error:null};
    }
    if(op.table==='account_deletion_transition'){
      const v=op.values;
      const row=await one(db,'select public.account_deletion_transition($1,$2,$3,$4,$5,$6,$7) as data',
        [v.p_action,v.p_user,v.p_request,v.p_requested,v.p_due,v.p_claim,v.p_admin]);
      return {data:row.data,error:null};
    }
    if(op.table!=='user_deletion_requests')return;
    const values=[];
    const value=v=>{values.push(v);return '$'+values.length;};
    const conditions=op.filters.map(([action,column,v])=>{
      if(action==='or'){
        assert.equal(v,'user_id.eq.'+subject+',user_id.is.null');
        return '(user_id='+value(subject)+' or user_id is null)';
      }
      assert.equal(action,'eq');
      assert.match(column,/^(user_id|deletion_request_id|requested_at|scheduled_at|status|execution_token)$/);
      return column+'='+value(v);
    });
    const select='*, requested_at::text as requested_at,scheduled_at::text as scheduled_at,completed_at::text as completed_at';
    let sql='select '+select+' from user_deletion_requests where '+conditions.join(' and ');
    if(op.action==='update'){
      const fields=Object.entries(op.values).map(([column,v])=>{
        assert.match(column,/^[a-z_]+$/);return column+'='+value(v);
      });
      sql='update user_deletion_requests set '+fields.join(',')+' where '+conditions.join(' and ')+' returning '+select;
    }
    const result=await rows(db,sql,values);
    assert.ok(result.length<=1);
    return {data:result[0]??null,error:null};
  };
  if(mode==='restart'){
    // The queue owner and the scheduler use the same service adapter.
    f.client.auth.admin.getUserById=async id=>{
      assert.equal(id,subject);
      const count=(await one(db,"select count(*)::int as n from fixture_effects where subject=$1 and effect='auth'",[id])).n;
      return count===1?{data:{user:null},error:{status:404,code:'user_not_found'}}:{data:{user:{id}},error:null};
    };
    const original=f.client.from;
    f.client.from=table=>{
      if(table!=='user_deletion_requests')return original(table);
      const builder=original(table);
      const eq=builder.eq;
      builder.eq=(field,v)=>{
        if(field!=='status'||v!=='pending')return eq(field,v);
        const query={lte:(column,instant)=>{
          assert.equal(column,'scheduled_at');
          return {order:()=>({limit:async cap=>({error:null,data:await rows(db,
            "select deletion_request_id,user_id,requested_at::text,scheduled_at::text,status from user_deletion_requests where status='pending' and scheduled_at <= $1 order by scheduled_at limit $2",[instant,cap])})})};
        }};
        return query;
      };
      return builder;
    };
  }
  return f;
}

async function interrupted(mode,id){
  assert.ok(['auth','storage','prepare'].includes(mode));
  const db=await connect();
  await db.query('set role service_role');
  globalThis.fetch=async()=>{throw Error('No network transport allowed');};
  const {executeAccountDeletion}=await import('../../../artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts');
  const f=await appFixture(db,id,mode);
  const row=await one(db,"select deletion_request_id,requested_at::text, scheduled_at::text from user_deletion_requests where user_id=$1",[id]);
  const result=await executeAccountDeletion(f.client,id,{actorId:null,review:{
    deletionRequestId:row.deletion_request_id,requestedAt:row.requested_at,scheduledAt:row.scheduled_at,
  }});
  assert.fail('Worker did not reach breakpoint '+mode+' '+JSON.stringify(result.steps.filter(s=>!s.ok)));
}

async function stopWorker(id,mode){
  await control.query("insert into profiles(id,account_status,role) values($1,'deactivated','user')",[id]);
  const original=await one(control,"insert into user_deletion_requests(user_id,requested_at,scheduled_at) values($1,now()-interval '31 days',now()-interval '1 day') returning deletion_request_id,receipt_code",[id]);
  const child=spawnSync(process.execPath,['--import','tsx/esm',fileURLToPath(import.meta.url),host,mode,id],
    {encoding:'utf8',timeout:25000});
  assert.equal(child.status,71,child.stderr);
  assert.equal((await snapshot(id)).status,'executing');
  return original;
}

async function restart(){
  const {processDueDeletions}=await import('../../../artifacts/api-server/src/lib/accountDeletionScheduler.ts');
  const {_setTestServiceClient}=await import('../../../artifacts/api-server/src/lib/supabase.ts');
  const {DELETION_WORKER_VERSION:worker,DELETION_POLICY_VERSION:policy,reconcileDeletionReceipts}=
    await import('../../../artifacts/api-server/src/services/accountDeletion/deletionRequests.ts');
  const effects=id=>rows(control,'select effect from fixture_effects where subject=$1 order by effect',[id]);
  const expected=[{effect:'auth'},{effect:'storage'}];
  const advance=id=>control.query("update user_deletion_requests set auth_check_after=now()-interval '1 second' where user_id=$1 and auth_check_after is not null",[id]);
  const flag=enabled=>control.query("update feature_flags set enabled=$1 where flag='account_deletion_worker_enabled'",[enabled]);
  const due=async db=>(await one(db,'select account_deletion_auth_due($1,$2)->\'checks\' as value',[policy,worker])).value;
  const issue=async (db,item)=>one(db,"select account_deletion_auth_checkpoint('recover',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)->>'state' as state",
    [item.user_id,item.deletion_request_id,item.requested_at,item.scheduled_at,item.execution_token,policy,worker,item.deleted_counts,item.tombstoned_counts,item.auth_check_after]);
  const receipt=original=>one(control,'select * from user_deletion_requests where deletion_request_id=$1',[original.deletion_request_id]);
  const down=read(new URL('./recovery.down.sql',import.meta.url));
  for(const sig of ['account_deletion_auth_checkpoint(text,uuid,uuid,timestamptz,timestamptz,uuid,text,text,jsonb,jsonb,timestamptz)','account_deletion_auth_due(text,text)']){
    for(const role of ['service_role','anon','authenticated']){
      const result=await one(control,'select has_function_privilege($1,$2,\'execute\') as allowed,prosecdef from pg_proc where oid=$2::regprocedure',[role,sig]);
      assert.deepEqual(result,{allowed:role==='service_role',prosecdef:false});
    }
  }
  check('both recovery calls require service execution and use invoker rights');

  const id=uuid(44);
  const original=await stopWorker(id,'auth');
  assert.deepEqual(await effects(id),expected);
  const f=await appFixture(b,id,'restart');
  _setTestServiceClient(f.client);
  const early=await processDueDeletions();
  assert.equal(early.reconciliation.checked,0);
  const prepared=await receipt(original);
  assert.equal(prepared.status,'executing');
  assert.equal(prepared.deleted_counts.media_assets,1);
  assert.equal(prepared.completed_at,null);
  assert.equal(prepared.worker_version,worker);
  await assert.rejects(control.query(down),/Reconcile outstanding/);
  await control.query('rollback');
  check('no early check or incomplete rollback');
  await advance(id);
  await flag(false);
  assert.deepEqual(await due(c),[]);
  await flag(true);
  await a.query('begin');
  const first=await due(a);
  assert.equal(first.length,1);
  assert.deepEqual(await due(b),[]);
  await a.query('commit');
  assert.deepEqual(await due(b),[]);
  check('simultaneous receipt polls have one reader and respect the worker flag');
  const attempt=first[0];
  await flag(false);
  assert.equal((await issue(c,attempt)).state,'disabled');
  await flag(true);
  for(const patch of [
    {execution_token:uuid(199)}, {deletion_request_id:uuid(198)}, {requested_at:attempt.scheduled_at},
    {scheduled_at:attempt.requested_at}, {deleted_counts:{media_assets:2}}, {tombstoned_counts:{posts:100}},
    {user_id:stranger}, {deleted_counts:{posts:-1}}, {deleted_counts:{user_id:1}},
  ]){
    assert.notEqual((await issue(a,{...attempt,...patch})).state,'completed');
  }
  await control.query("update profiles set bio='changed' where id=$1",[id]);
  assert.equal((await issue(c,attempt)).state,'profile_changed');
  await control.query('update profiles set bio=null where id=$1',[id]);
  await advance(id);
  const second=(await due(c))[0];
  assert.notEqual(attempt.auth_check_after,second.auth_check_after);
  assert.equal((await issue(a,attempt)).state,'changed');
  assert.equal((await receipt(original)).completed_at,null);
  assert.equal((await one(control,"select count(*)::int as n from user_account_states where user_id=$1 and state='deleted'",[id])).n,0);
  check('late, disabled, edited, wrong-subject and invalid-count publication refused');
  const lookup=f.client.auth.admin.getUserById;
  for(const result of [
    {data:{user:{id}},error:null},
    {data:{user:null},error:{status:404,code:'not_found'}},
    {data:{user:null},error:{status:503,code:'user_not_found'}},
    {data:null,error:{status:404,code:'user_not_found'}},
    {data:{user:{id}},error:{status:404,code:'user_not_found'}}, null,
  ]){
    f.client.auth.admin.getUserById=async()=>{if(!result)throw Error('fixture response lost');return result;};
    await advance(id);
    assert.deepEqual((await processDueDeletions()).reconciliation,{checked:1,recovered:0,unresolved:1,needsReview:false,unavailable:false});
    assert.equal((await receipt(original)).status,'executing');
  }
  f.client.auth.admin.getUserById=lookup;
  check('present, generic absence, outage, malformed, contradictory and lost provider responses stay unresolved');
  const regular=f.state.before;
  for(const media of [{data:[{id}],error:null},{data:null,error:{message:'unavailable'}}]){
    f.state.before=op=>op.table==='media_assets'?media:regular(op);
    await advance(id);
    assert.equal((await processDueDeletions()).reconciliation.unresolved,1);
    assert.equal((await receipt(original)).status,'executing');
  }
  f.state.before=regular;
  check('late or unreadable media withholds completion');
  await control.query("alter table user_deletion_requests add constraint receipt_fault check (completed_at is null) not valid");
  await advance(id);
  assert.equal((await processDueDeletions()).reconciliation.unresolved,1);
  assert.equal((await receipt(original)).status,'executing');
  assert.equal((await one(control,"select count(*)::int as n from user_account_states where user_id=$1 and state='deleted'",[id])).n,0);
  await control.query('alter table user_deletion_requests drop constraint receipt_fault');
  check('receipt write failure rolls back state bookkeeping');
  let lost=0;
  f.state.before=async op=>{
    const outcome=await regular(op);
    if(op.table==='account_deletion_auth_checkpoint'&&op.values.p_action==='recover'){
      assert.equal(outcome.data.state,'completed');lost++;throw Error('lost recovery reply');
    }
    return outcome;
  };
  await advance(id);
  const run=await processDueDeletions();
  const done=await receipt(original);
  log('worker restart after accepted Auth deletion',{exit:71,status:done.status,run,effects:(await effects(id)).length});
  assert.equal(lost,1);
  assert.equal(done.status,'completed');
  assert.deepEqual(run.reconciliation,{checked:1,recovered:1,unresolved:0,needsReview:false,unavailable:false});
  assert.equal(done.receipt_code,original.receipt_code);
  assert.deepEqual(done.deleted_counts,prepared.deleted_counts);
  assert.deepEqual(done.tombstoned_counts,prepared.tombstoned_counts);
  for(const field of ['user_id','execution_token','executed_by','execution_started_at','execution_lease_expires_at','auth_check_after'])assert.equal(done[field],null);
  assert.equal((await processDueDeletions()).reconciliation.checked,0);
  assert.equal((await one(control,"select count(*)::int as n from user_account_states where user_id=$1 and state='deleted'",[id])).n,1);
  assert.deepEqual(await effects(id),expected);
  _setTestServiceClient(null);
  check('exit after accepted Auth deletion and a lost recovery reply still produce one verified anonymous receipt');

  const prior=await rows(control,'select * from user_deletion_requests order by deletion_request_id');
  await control.query(down);
  // An executor on an older database must stop even before media removal.
  const unready=uuid(47);
  await control.query("insert into profiles(id,account_status,role) values($1,'deactivated','user')",[unready]);
  await control.query("insert into user_deletion_requests(user_id,scheduled_at) values($1,now()-interval '1 hour')",[unready]);
  const pending=await snapshot(unready);
  const client=await appFixture(a,unready,'race');
  const {executeAccountDeletion}=await import('../../../artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts');
  const refused=await executeAccountDeletion(client.client,unready,{actorId:null,review:{
    deletionRequestId:pending.id,requestedAt:pending.requested,scheduledAt:pending.due,
  }});
  assert.equal(refused.ok,false);
  assert.deepEqual(refused.steps.map(s=>s.step),['claim_deletion_request']);
  assert.equal((await snapshot(unready)).status,'pending');
  assert.equal(client.state.operations.some(op=>op.action==='remove'||op.action==='delete'),false);
  assert.equal((await transition(c,'cancel',pending,null,null,unready)).state,'cancelled');
  await control.query('delete from user_deletion_requests where deletion_request_id=$1',[pending.id]);
  check('absent recovery migration blocks start, keeps cancellation available');
  await control.query(read('src/migrations/4366_account_deletion_receipt_recovery.sql'));
  assert.deepEqual(await rows(control,'select * from user_deletion_requests order by deletion_request_id'),prior);
  check('populated recovery rollback and reapply preserve original receipts',{rollback:digest(down)});

  for(const [mode,n] of [['storage',45],['prepare',46]]){
    const subject=uuid(n);
    const seed=await stopWorker(subject,mode);
    const scoped=await appFixture(b,subject,'restart');
    if(mode==='storage'){
      await control.query("update user_deletion_requests set execution_started_at=now()-interval '16 minutes' where user_id=$1",[subject]);
    }
    await advance(subject);
    const report=await reconcileDeletionReceipts(scoped.client);
    assert.equal(report.unavailable,false);
    assert.equal(report.needsReview,true);
    assert.equal(report.unresolved,mode==='prepare'?1:0);
    assert.equal(report.recovered,0);
    assert.equal((await receipt(seed)).status,'executing');
    const profile=await one(control,'select account_status from profiles where id=$1',[subject]);
    // Profile is already anonymised at prepare. 4365 rejects a deleted profile
    // before reading its executing row, and a deactivated profile at the row.
    assert.equal(profile.account_status,mode==='prepare'?'deleted':'deactivated');
    assert.equal((await transition(c,'reserve',await snapshot(subject),null,null,subject)).state,
      mode==='prepare'?'unavailable':'in_progress');
    assert.deepEqual(await effects(subject),[{effect:'storage'}]);
    check('process exit after '+mode+' stays fenced without another storage or Auth call');
  }
  // Only the queue selector is exercised below. No provider or cascade is called.
  await control.query(`insert into profiles(id,role,account_status)
    select gen_random_uuid(),'user','deleted' from generate_series(1,12)`);
  await control.query(`insert into user_deletion_requests(user_id,status,scheduled_at,execution_token,
    execution_started_at,execution_lease_expires_at,auth_check_after,policy_version,worker_version)
    select id,'executing',now(),gen_random_uuid(),now(),now()+interval '1 minute',now()-interval '1 minute',$1,$2
      from profiles where account_status='deleted' and handle is null`,[policy,worker]);
  const [batch,rest]=[await due(a),await due(b)];
  assert.deepEqual([batch.length,rest.length],[10,2]);
  assert.equal(new Set([...batch,...rest].map(item=>item.deletion_request_id)).size,12);
  assert.deepEqual(await due(c),[]);
  check('ten-check cap rotates all twelve overdue receipts without reissuing the first batch');
}
