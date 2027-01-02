import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

// Reuse the named party, real dispatch route, coordinator and admission owner.
export async function exerciseRoster({
  sql,log,call,trip,booker,attendee,manager,propose,publish,owner,approve,compass,
  action,cmd,work,receipts,install,migrate,rosterInstalled,rosterUp,rosterDown,draftUp,draftDown,withdrawalUp,withdrawalDown,
  retirementInstalled,retirementUp,retirementDown,holdInstalled,holdUp,holdDown,
}) {
  const member = `where trip_id='${trip}' and user_id='${attendee}'`;
  const change = patch => sql(`update trip_members set ${patch} ${member}`);
  const retain = "permissions='{\"access\":\"retained_record_only\"}'";
  const restore = "status='accepted',permissions=null";
  const pending = await propose(await publish("Roster review",150));
  const initial = await pending.coordinate("booker",{action:"proposal"});
  const queued = await pending.enqueue();
  const op = {operation:queued.operation,review:(await owner.review(pending.id)).review};
  assert.equal((await owner.command(pending.id,"reserve",op)).state,"reserved");
  const visible = () => JSON.parse(sql(`select jsonb_build_object(
    'scope',roam_trip_scope(l),
    'panel',roam_trip_panel('${attendee}','${trip}')?'links',
    'watch',exists(select from jsonb_array_elements(roam_watch_trips('${attendee}')->'trips') row where row->>'id'='${trip}'),
    'feed',roam_viewer_trips('${attendee}')?'${trip}')
    from roam_trip_links l where id='${pending.id}'`));
  assert.deepEqual(visible(),{scope:true,panel:true,watch:true,feed:true});
  change(retain);
  if (!rosterInstalled) { install(rosterUp); install(withdrawalUp); }
  const restricted = visible();
  await pending.link("attendee",{action:"read"},404);
  await pending.submit(404);
  await call("attendee","/roam/trips/"+trip,null,404);
  assert.equal(sql(`select roam_watch_trip_choice('${attendee}','trip-review','choose','Fixture City','${trip}')->>'error'`),"not_found");
  change(restore);
  const restored = await pending.review();
  const resumed = await work();
  const actual = {restricted,consents:restored.consentCount,resumed,requests:receipts(pending)};
  log("Record-only access and rejoining before an interrupted worker returns",actual);
  assert.deepEqual(actual,{restricted:{scope:false,panel:false,watch:false,feed:false},
    consents:1,resumed:"fenced",requests:0});
  assert.equal(sql(`select bool_and(not has_function_privilege(r,f,'EXECUTE'))
    from unnest(array['anon','authenticated','service_role']) r,
    unnest(array['roam_revoke_member()','roam_forget_member_consent(uuid,uuid)','roam_fence_delegation(uuid)']) f`),"t");
  const consent = () => pending.link("attendee",{action:"consent",checkpoint:1});
  await pending.submit(409);
  await consent();
  assert.equal((await pending.coordinate("booker",{action:"delegate",scope:initial.scope,checkpoint:1},409)).error,"party_review_required");
  await assert.rejects(owner.command(pending.id,"execute",op));
  const reserve = async () => {
    const {operation}=await pending.enqueue();
    const grant={operation,review:(await owner.review(pending.id)).review};
    assert.equal((await owner.command(pending.id,"reserve",grant)).state,"reserved");
    return grant;
  };
  const next = await reserve();
  assert.notEqual(next.operation,op.operation);
  // 4440 needs 4343 for somebody who leaves the trip, so 4343 does not go before it, paused or not.
  const departureInstalled = sql("select to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') is not null")==="t";
  const refused = reason => {
    const failed=migrate(rosterDown);
    assert.notEqual(failed.status,0);
    assert.match(failed.stderr,reason);
  };
  refused(departureInstalled ? /Roll back 4440 before 4343/ : /Pause the Roam owner/);
  sql("update feature_flags set enabled=false where flag='shared_moments_enabled'");
  try {
    if (departureInstalled) refused(/Roll back 4440 before 4343/);
    else {
    if (holdInstalled) install(holdDown);
    const retirement = retirementInstalled();
    if (retirement) install(retirementDown);
    install(withdrawalDown);
    if (rosterInstalled) install(draftDown);
    install(rosterDown);
    install(rosterUp);
    if (rosterInstalled) install(draftUp);
    install(withdrawalUp);
    if (retirement) install(retirementUp);
    if (holdInstalled) install(holdUp);
    }
  } finally {
    sql("update feature_flags set enabled=true where flag='shared_moments_enabled'");
  }
  change("permissions='{}'");
  assert.equal((await owner.command(pending.id,"reconcile",next)).state,"reserved");
  assert.equal((await pending.enqueue()).operation,next.operation);

  // Hold the actual withdrawal lock while an interrupted process resumes.
  await delayed(sql,"roam_coordinate",`update trip_members set status='left' ${member}`,"",
    () => pending.coordinate("manager",{action:"execute",...next},409),"review_selection_again");
  change(restore);
  assert.equal((await pending.review()).consentCount,1);
  assert.equal(await work(),"fenced");
  assert.equal(receipts(pending),0);
  log("Resuming behind a membership withdrawal after a paused rollback",{
    preservedReservation:true, oldScopeRejected:true, waitingWorker:"fenced",newRequests:0,
  });

  // Commit the admission, lose the reply, then remove and reinvite the member.
  await consent();
  const admitted=await reserve();
  await owner.command(pending.id,"execute",admitted);
  const proof=(await pending.review()).receipt;
  change("status='removed'");
  assert.equal(await work(),"submitted");
  assert.equal(await work(),"idle");
  assert.deepEqual(JSON.parse(sql(`select receipt from roam_core_jobs where operation='${admitted.operation}'`)),proof);
  change(restore);
  assert.equal((await pending.review()).consentCount,1);
  const hostDecision=cmd("approve",{requestId:pending.id,bookerId:booker,party:2});
  assert.equal((await action("host",hostDecision,409,pending.outing)).error,"party_review_required");
  const seats=()=>Number(sql(`select roam_seats_used('${pending.outing}',now())`));
  assert.equal(seats(),0);
  await consent();
  // Hold only the native party, after the calendar check. A late host
  // decision must not allocate a seat using the membership seen before waiting.
  const decision=cmd("approve",{requestId:pending.id,bookerId:booker,party:2});
  await delayed(sql,"roam_admission_command",
    `do $$ begin perform 1 from roam_parties where request_id='${pending.id}' for update; end $$`,
    `update trip_members set status='removed' ${member}`,
    () => action("host",decision,409,pending.outing),"party_review_required");
  assert.equal(seats(),0);
  assert.equal(sql(`select count(*) from roam_admission_receipts where action_key='${decision.key}'`),"0");
  assert.equal(receipts(pending),1);
  change(restore);
  assert.equal((await pending.review()).consentCount,1);
  await consent();
  log("Member removed during host approval", {blocked:true,approvalReceipts:0,requests:1,seats:0});
  await approve(pending);
  await compass(pending);
  assert.equal(seats(),2);
  // The full suite already shares a different trip with the booker.
  // Isolate this relationship and verify independent connections stay intact.
  const peers = who => JSON.parse(sql(`set role service_role;select roam_people_peers('${who}')->'trips'`)).sort();
  const independent = sql(`select exists(select from trip_members a join trip_members b using(trip_id)
    where a.user_id='${attendee}' and b.user_id='${booker}' and a.trip_id<>'${trip}'
    and a.status='accepted' and b.status='accepted')`)==="t";
  const otherPeers = peers(attendee).filter(person=>independent || person!==booker);
  assert.ok(!otherPeers.includes(manager));
  const peerScope = () => [peers(attendee).includes(manager), peers(manager).includes(attendee)];
  sql(`insert into trip_members(trip_id,user_id,role,status) values ('${trip}','${manager}','member','accepted')`);
  assert.deepEqual(peerScope(),[true,true]);
  change(retain);
  assert.deepEqual(visible(),restricted);
  assert.deepEqual(peerScope(),[false,false]);
  assert.deepEqual(peers(attendee),otherPeers);
  await compass();
  assert.equal(seats(),2);
  assert.equal(sql(`select bool_and(roam_party_conflict(o,person,null)) from roam_occurrences o,
    unnest(array['${booker}'::uuid,'${attendee}'::uuid]) person where o.id='${pending.outing}'`),"t");
  change(restore);
  assert.equal((await pending.review()).wholePartyApproved,false);
  await compass();
  await consent();
  await compass(pending);
  assert.equal(receipts(pending),1);
  assert.equal(seats(),2);
  assert.deepEqual((await pending.review()).receipt,proof);
  sql(`delete from trip_members ${member};
    insert into trip_members(trip_id,user_id,status) values ('${trip}','${attendee}','accepted')`);
  assert.equal((await pending.review()).consentCount,1);
  await compass();
  const withdraw=cmd("withdraw",{requestId:pending.id});
  const release=await action("booker",withdraw,200,pending.outing);
  assert.equal(release.outcome,"withdrawn");
  assert.deepEqual(await action("booker",withdraw,200,pending.outing),release);
  assert.equal(seats(),0);
  await compass();
  assert.equal(receipts(pending),1);
  assert.deepEqual((await pending.review()).receipt,proof);
  log("Membership loss after a lost reply, fresh approval, deletion and repeated withdrawal", {
    requests:1,seatsBeforeWithdrawal:2,seatsAfterWithdrawal:0,calendarEntriesAfterWithdrawal:0,receiptPreserved:true,
  });
}

export async function delayed(sql,routine,lock,finish,send,refusal) {
  const holder=spawn("psql",["-XAtq","-v","ON_ERROR_STOP=1"],{stdio:["pipe","pipe","inherit"]});
  const exit=once(holder,"exit");
  const ready=once(holder.stdout,"data",{signal:AbortSignal.timeout(6000)});
  holder.stdin.write(`begin; ${lock};select pg_backend_pid();\n`);
  try {
    const pid=String((await ready)[0]).trim();
    assert.match(pid,/^\d+$/);
    const attempt=send().catch(e=>e);
    const limit=Date.now()+5000;
    let blocked=false;
    while (!blocked && Date.now()<limit) {
      blocked=sql(`select exists(select from pg_stat_activity a where datname=current_database()
        and ${pid}=any(pg_blocking_pids(a.pid)) and query like '%${routine}%')`)==="t";
      if (!blocked) await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.ok(blocked,routine+" must reach the database lock");
    holder.stdin.end(finish+";commit;\n");
    const reply=await attempt;
    if (reply instanceof Error) throw reply;
    assert.equal(reply.error,refusal);
  } finally {
    if (!holder.stdin.writableEnded) holder.stdin.end("rollback;\n");
    assert.equal((await exit)[0],0);
  }
}
