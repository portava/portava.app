import { delayed } from "./exercise_roster.mjs";
import { comesOffBefore } from "./written_order.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// This runs only inside verify_seats.py's disposable integrated clone. Supply
// an already reviewed plan and confirmed partner as fixture inputs. Exercise
// the installed mixed claim, permit, worker transport, Roam admission and
// private Compass projection. The independent database suite covers the real
// Trips review inputs with a simulated admission owner.
export async function exerciseMixedDispatch({
  sql, log, call, trip, stop, booker, manager, propose, publish, owner, compass, action, cmd, install, migrate, upgrade,
  holdInstalled, holdUp, holdDown,
}) {
  const up="src/migrations/4348_trail_host_admission.sql";
  const down="../../db/rollback/2026-12-16-4348-trail-host-admission-rollback.sql";
  const installed=()=>sql("select to_regprocedure('public.trail_host_admission_current(public.roam_parties)') is not null")==="t";
  // 4348 expects the admission owner 4391 patches. Take 4391 off around each step, with the owner paused.
  const withoutHold=step=>{
    if (!holdInstalled) return step();
    install(holdDown);
    step();
    install(holdUp);
  };
  if (!upgrade && !installed()) {
    sql("update feature_flags set enabled=false where flag='shared_moments_enabled'");
    try { withoutHold(()=>install(up)); }
    finally { sql("update feature_flags set enabled=true where flag='shared_moments_enabled'"); }
  }
  const target=await propose(await publish("Delayed mixed dispatch",60));
  const {operation}=await target.enqueue();
  const {review}=await owner.review(target.id);
  const pair=randomUUID(), version=randomUUID(), request=randomUUID(), prior=randomUUID();
  const sources=["trail_reviewed_job(uuid,uuid,uuid,uuid)","trail_mixed_native(public.trail_mixed_recoveries)"];
  const definitions=()=>sources.map(fn=>sql(`select pg_get_functiondef('public.${fn}'::regprocedure)`));
  const saved=definitions();
  const restore=saved.map(source=>source+";").join("\n");
  const standIns=`
      create or replace function public.trail_reviewed_job(actor uuid,target uuid,request_id uuid,version_id uuid)
      returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
        select plan from fixture_review where approved and actor='${booker}' and target='${trip}'
          and request_id='${request}' and version_id='${version}'
      $$;
      create or replace function public.trail_mixed_native(x public.trail_mixed_recoveries)
      returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
        select jsonb_build_object('currentTerms',true,'assigned',true,'rabReceipt',f.evidence,'link',l.id,
          'roamState',z.state,'people',l.people,'party',cardinality(l.people),'currency','USD','rabPrice',100,
          'starts',extract(epoch from o.starts_at),'ends',extract(epoch from o.ends_at),'place',o.venue,
          'rabStarts',extract(epoch from o.starts_at),'rabEnds',extract(epoch from o.ends_at))
        from fixture_review f cross join roam_trip_links l join roam_occurrences o on o.id=l.outing_id
        left join roam_coord_operations z on z.link=l.id and z.operation=x.roam
        where l.id='${target.id}' and x.id='${pair}'
      $$;`;
  const recorded=()=>sql(`select count(*) from roam_admission_receipts where action_key='${target.id}'`);
  const work=claim=>({operation,review,claim});
  const run=(op,claim,status=200)=>target.coordinate("manager",{action:op,operation,review,...(claim?{claim}:{})},status);
  try {
    sql(`begin;
      insert into trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam)
        values ('${pair}','${trip}','${request}','${version}',1,'${stop}','${booker}','${manager}','${prior}','${operation}');
      create table fixture_review as
        select true as approved,'{"id":"prior-confirmation","units":1.000}'::jsonb as evidence,
        jsonb_build_object('version','${version}','trip','${trip}','request','${request}','generation',1,'quote',gen_random_uuid(),
          'attendees',l.people,'allocations',jsonb_build_array(jsonb_build_object(l.booker,100)),
          'binding',jsonb_build_object('currency','USD','deadline',extract(epoch from o.ends_at)::bigint,
            'until',extract(epoch from o.starts_at)::bigint,'stops',jsonb_build_array(jsonb_build_object(
             'stop',l.stop_id,'place',o.venue,'start',extract(epoch from o.starts_at),'duration',extract(epoch from o.ends_at-o.starts_at),'price',100)))) as plan
        from roam_trip_links l join roam_occurrences o on o.id=l.outing_id where l.id='${target.id}';
      revoke all on fixture_review from public,anon,authenticated,service_role;
      ${standIns}
      insert into trail_party_funding(trip,request,version,generation,payer,currency,planned,uncovered,valid_until)
       values ('${trip}','${request}','${version}',1,'${booker}','USD',100,0,extract(epoch from now())::bigint+600);
      commit;`);
    const unchanged = () => sql(`select jsonb_build_array(to_jsonb(l),to_jsonb(j),to_jsonb(m))
      from roam_trip_links l join roam_core_jobs j on j.link=l.id join trail_mixed_recoveries m on m.roam=j.operation
      where l.id='${target.id}'`);
    const stateBefore = unchanged();
    assert.ok(stateBefore);
    const refusal = await call("booker","/roam/trip-links/"+randomUUID(),{
      action:"replace_party",previous:target.id,stop,version:0,outing:target.outing,checkpoint:1,people:[booker],
    },409);
    assert.equal(refusal.error,"review_selection_again");
    assert.equal(unchanged(),stateBefore);
    log("Kept registered mixed-service travelers with the original recovery owner",{newDrafts:0});
    function claim() {
      const id=randomUUID();
      assert.equal(sql(`select trail_mixed_claim('${manager}','${id}')->>'id'`),pair);
      return id;
    }
    const permit=id=>sql(`select trail_mixed_effect_permit('${manager}','${pair}','${id}',plan,'${operation}',jsonb_set(evidence,'{units}','1')) from fixture_review`);
    const first=claim();
    assert.equal(permit(first),"t");
    sql(`update trail_mixed_recoveries set due=now() where id='${pair}'`);
    const second=claim();
    await run("reserve",null,409);
    await run("reserve",first,409);
    await run("reserve",second,409);
    assert.equal(permit(second),"t");
    await target.coordinate("manager",{action:"reserve",operation:randomUUID(),review},409);
    await run("reconcile",second,400);
    assert.equal((await owner.command(target.id,"reserve",work(second))).state,"reserved");
    await target.submit(409);
    await run("execute",second,409); // the permit was for reserve only
    assert.equal(permit(second),"t");
    const seats=async()=>assert.equal((await call("booker","/roam/outings/"+target.outing)).remaining,3);
    const clean=async()=>{
      await seats();
      assert.equal(recorded(),"0");
      assert.equal(sql(`select count(*) from roam_parties where request_id='${target.id}'`),"0");
      assert.equal(sql(`select count(*) from roam_trip_links where id='${target.id}' and receipt is not null`),"0");
      assert.equal((await owner.command(target.id,"reconcile",{operation,review})).state,"reserved");
    };
    const funding=`where version='${version}'`;
    sql(`update trail_party_funding set closed_at=now() ${funding}`);
    await run("execute",second,409);
    sql(`update trail_party_funding set closed_at=null,valid_until=extract(epoch from now())::bigint ${funding}`);
    await run("execute",second,409);
    sql(`update trail_party_funding set valid_until=extract(epoch from now())::bigint+800 ${funding}`);
    await run("execute",second,409);
    assert.equal(permit(second),"t");
    sql(`update fixture_review set evidence='{"id":"other-confirmation"}'`);
    await run("execute",second,409);
    sql(`update fixture_review set evidence='{"id":"prior-confirmation","units":1.000}'`);
    await clean();

    // Withdraw the decision on another connection while the real admission
    // waits for the traveler's calendar. Prove the wait before releasing it.
    const holder=spawn("psql",["-XAtq","-v","ON_ERROR_STOP=1"],{stdio:["pipe","pipe","inherit"]});
    const waiting=once(holder.stdout,"data",{signal:AbortSignal.timeout(6000)});
    const exited=once(holder,"exit");
    holder.stdin.write(`begin;select pg_backend_pid() from pg_advisory_xact_lock(hashtextextended('${booker}',4059));\n`);
    try {
      const pid=String((await waiting)[0]).trim();
      assert.match(pid,/^\d+$/);
      const pending=run("execute",second,409).catch(e=>e);
      const until=Date.now()+5000;
      let blocked=false;
      while (!blocked && Date.now()<until) {
        blocked=sql(`select exists(select from pg_stat_activity a where datname=current_database()
          and ${pid}=any(pg_blocking_pids(a.pid)) and query like '%roam_coordinate%')`)==="t";
        if(!blocked) await new Promise(resolve=>setTimeout(resolve,25));
      }
      assert.ok(blocked,"the mixed worker must reach the traveler's calendar lock");
      holder.stdin.end("update fixture_review set approved=false;commit;\n");
      const reply=await pending;
      if(reply instanceof Error) throw reply;
      assert.equal(reply.error,"review_selection_again");
    } finally {
      if(!holder.stdin.writableEnded) holder.stdin.end("rollback;\n");
      assert.equal((await exited)[0],0);
    }
    await clean();
    assert.equal(permit(second),"f");
    log("Rejected missing and superseded workers, changed funding, receipt drift and withdrawal during calendar wait",
      {afterWithdrawal:recorded(),preserved:"reserved"});
    sql(`update fixture_review set approved=true;update trail_mixed_recoveries set due=now() where id='${pair}'`);
    const third=claim();
    await run("execute",second,409);
    await run("execute",third,409);
    assert.equal(permit(third),"t");
    await owner.command(target.id,"execute",work(third)); // discard the response
    const receipt=await owner.command(target.id,"reconcile",{operation,review});
    assert.equal(receipt.state,"submitted");
    assert.equal(receipt.receipt.actionKey,target.id);
    assert.equal(recorded(),"1");
    // A pending submission survives worker rotation and a paused rollback.
    // Neither operation may rewrite the claim that identifies the original terms.
    const dispatchClaim=()=>sql(`select roam_dispatch_claim from trail_mixed_recoveries where id='${pair}'`);
    if(!installed()) install(up);
    assert.equal(dispatchClaim(),third);
    assert.equal(sql(`select bool_and(not has_function_privilege(r,f,'EXECUTE'))
      from unnest(array['anon','authenticated','service_role']) r,
        unnest(array['trail_host_admission_current(public.roam_parties)','trail_save_dispatch_claim()']) f`),"t");
    sql(`update trail_mixed_recoveries set due=now() where id='${pair}'`);
    const rotated=claim();
    assert.notEqual(rotated,third);
    assert.equal(dispatchClaim(),third);
    let baseline=unchanged();
    // The time a request was queued goes with 4434 and is not invented again. Everything else has to stay.
    const kept=()=>unchanged().replace(/"(enqueued_at|unsent_reason)": (null|"[^"]*"),? ?/g,"").replaceAll(", }","}");
    const refused=(file,reason)=>{
      const unsafe=migrate(file);
      assert.notEqual(unsafe.status,0);
      assert.match(unsafe.stderr,reason);
      assert.equal(unchanged(),baseline);
    };
    // The order is asked before the pause: 4434 goes before 4391, and 4391 before 4348.
    const expiryInstalled=sql("select to_regprocedure('public.roam_end_unsubmitted(uuid,text)') is not null")==="t";
    refused(down,holdInstalled ? /Roll back 4391 before 4348/ : /Pause the Roam owner/);
    sql("update feature_flags set enabled=false where flag='shared_moments_enabled'");
    try {
      // 4391 also patches the native reader. Put the installed owners back while the files come off and return.
      sql("begin;"+restore+"commit;");
      if (expiryInstalled) {
        refused(down,/Roll back 4391 before 4348/);
        refused(holdDown,/Roll back 4434 before 4391/);
        // In the written order 4434 goes beside a request that was sent. 4431 does not, because its host could never answer
        // it afterwards, so nothing gets to 4348 until the request is over. What went returns.
        const later=comesOffBefore("4348",sql), end=later.findIndex(file=>file.n==="4431"), before=kept();
        assert.ok(end>later.findIndex(file=>file.n==="4434"));
        for (const {down:file} of later.slice(0,end)) { install(file); assert.equal(kept(),before); }
        const waits=migrate(later[end].down);
        assert.notEqual(waits.status,0);
        assert.match(waits.stderr,/A paired request still waits for its host/);
        assert.equal(kept(),before);
        for (const {up:file} of later.slice(0,end).reverse()) { install(file); assert.equal(kept(),before); }
        baseline=unchanged();
      } else withoutHold(()=>{
        install(down);
        assert.equal(installed(),false);
        assert.equal(unchanged(),baseline);
        install(up);
        assert.equal(unchanged(),baseline);
      });
      assert.deepEqual(definitions(),saved);
      sql("begin;"+standIns+"commit;");
      assert.equal(unchanged(),baseline);
    } finally {
      sql("update feature_flags set enabled=true where flag='shared_moments_enabled'");
    }
    assert.equal(recorded(),"1");
    log(expiryInstalled ? "No paused rollback goes past 4431, and the submitted request, dispatch evidence and new worker stay"
      : "Preserved the submitted request, dispatch evidence and new worker through paused rollback",
      {rotated:true,requests:1,privateHelpers:2,unsafeRollback:"refused"});
    const decision=cmd("approve",{requestId:target.id,bookerId:booker,party:2});
    const proofCount=()=>Number(sql(`select count(*) from roam_admission_receipts where outing_id='${target.outing}' and action_key='${decision.key}'`));
    const host=status=>action("host",decision,status,target.outing);
    // The host command was valid at start. Revoke the Trips review as a
    // second transaction commits, while the owner waits for the party row.
    await delayed(sql,"roam_admission_command",
      `do $$ begin perform 1 from roam_parties where request_id='${target.id}' for update; end $$`,
      "update fixture_review set approved=false",()=>host(409),"party_review_required");
    const retained=async()=>{
      assert.equal(proofCount(),0);
      assert.equal(recorded(),"1");
      assert.deepEqual(await owner.command(target.id,"reconcile",{operation,review}),receipt);
      await seats();
      await compass();
    };
    await retained();
    assert.equal((await host(409)).error,"party_review_required");
    await retained();
    sql("update fixture_review set approved=true");
    log("Host approval refused after withdrawal during party lock",{requests:1,seats:0,hostReceipts:0,calendarEntries:0});
    const refuse=async()=>{
      assert.equal((await host(409)).error,"party_review_required");
      await retained();
    };
    sql(`update trail_party_funding set closed_at=now() ${funding}`);
    await refuse();
    sql(`update trail_party_funding set closed_at=null,planned=101 ${funding}`);
    await refuse();
    sql(`update trail_party_funding set planned=100 ${funding};
         update fixture_review set evidence='{"id":"different-partner-receipt"}'`);
    await refuse();
    sql(`update fixture_review set evidence='{"id":"prior-confirmation","units":1.000}',
      plan=jsonb_set(plan,'{generation}','2')`);
    await refuse();
    sql(`update fixture_review set plan=jsonb_set(plan,'{generation}','1');
      update trail_mixed_recoveries set roam_dispatch_claim=lease where id='${pair}'`);
    await refuse();
    sql(`update trail_mixed_recoveries set roam_dispatch_claim='${third}' where id='${pair}';
      update roam_core_jobs set state='submitted',receipt='{}' where operation='${operation}'`);
    await refuse();
    sql(`update roam_core_jobs set state='queued',receipt=null where operation='${operation}'`);
    assert.equal(unchanged(),baseline);
    log("Held the same request after funding, partner, review, claim and published receipt changes",
      {refusals:6,hostReceipts:0,seats:0});
    const accepted=await host(200);
    assert.equal(accepted.outcome,"approved");
    assert.equal(proofCount(),1);
    assert.equal((await target.link("attendee",{action:"read"})).wholePartyApproved,true);
    assert.equal((await call("booker","/roam/outings/"+target.outing)).remaining,1);
    sql("update fixture_review set approved=false");
    assert.deepEqual(await host(200),accepted);
    assert.equal(proofCount(),1);
    await compass(target);
    const withdrawal=cmd("withdraw",{requestId:target.id});
    const withdraw=()=>action("booker",withdrawal,200,target.outing);
    const released=await withdraw();
    assert.equal(released.outcome,"withdrawn");
    assert.deepEqual(await withdraw(),released);
    await compass();
    await seats();
    assert.equal(recorded(),"1");
    log("Reclaimed the same operation after fresh approval and reconciled a lost reply",
      {originalRequests:1,duplicateWithdrawals:1,calendarEntriesAfterWithdrawal:0});
    if (expiryInstalled) {
      // The request is over. Now every file of the written order goes, 4348 after them, and all of them return.
      const later=comesOffBefore("4348",sql), before=kept();
      sql("update feature_flags set enabled=false where flag='shared_moments_enabled'");
      try {
        sql("begin;"+restore+"commit;");
        for (const {down:file} of later) { install(file); assert.equal(kept(),before); }
        install(down);
        assert.equal(installed(),false);
        assert.equal(kept(),before);
        install(up);
        for (const {up:file} of [...later].reverse()) { install(file); assert.equal(kept(),before); }
        assert.equal(installed(),true);
        assert.deepEqual(definitions(),saved);
        sql("begin;"+standIns+"commit;");
      } finally {
        sql("update feature_flags set enabled=true where flag='shared_moments_enabled'");
      }
      assert.equal(recorded(),"1");
      assert.equal(proofCount(),1);
      assert.deepEqual(await withdraw(),released);
      await compass();
      await seats();
      log("4348 and the files on it came off in the written order beside the finished request, and returned",{files:[...later.map(file=>file.n),"4348"],requests:1});
    }
  } finally {
    sql("begin;"+restore+"drop table if exists fixture_review;commit;");
  }
}
