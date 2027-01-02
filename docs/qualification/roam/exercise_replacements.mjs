import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

// Run through the installed admission, Trips, coordinator and Compass owners.
// Only the dated stop, its crew and the coordinator grant are fixture records.
export async function exerciseReplacements({
  f, sql, call, action, cmd, publication, owner, client, runRoamCoordinator, log,
}) {
  const trip = randomUUID(), stop = randomUUID();
  const { booker, attendee, manager } = f.users;
  const people = [booker, attendee];
  const base = Date.now();
  const at = (minutes) => new Date(base + minutes * 60_000).toISOString();
  sql(`insert into trips(id,owner_id,title,destination_city) values ('${trip}','${booker}','Return','Fixture City');
    insert into trip_members(trip_id,user_id,status) values ('${trip}','${attendee}','accepted');
    insert into trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private)
      values ('${stop}','${trip}','${booker}','Reviewed stop','${f.place}',now()-interval '5 minutes',now()+interval '5 hours',false);
    insert into roam_trip_coordinators values ('${trip}','${manager}',now()+interval '1 hour')`);
  async function publish(meeting, start=30, source={}) {
    const id = randomUUID();
    const result = await call("host", "/roam/publications", {
      ...publication, ...source, id, meeting, startsAt: at(start), endsAt: at(start+55),
      requestUntil: at(start+15), decisionUntil: at(start+30), meetUntil: at(start+40),
    });
    assert.equal(result.outcome, "published");
    return id;
  }
  const propose = async (outing, item=stop, version=0) => {
    const id = randomUUID();
    const request = { action:"propose", stop:item, version, outing, checkpoint:1, people };
    const link = (role, body, status) => call(role, "/roam/trip-links/"+id, body, status);
    const consent = role => link(role, { action:"consent", checkpoint:1 });
    const coordinate = (role, body, status) => call(role, "/roam/coordination/"+id, body, status);
    const submit = status => link("booker", {action:"submit"}, status);
    const review = () => link("booker", request);
    const enqueue = async () => {
      const { scope } = await coordinate("booker", {action:"proposal"});
      return call("booker", "/trips/roam/"+id+"/dispatch", { scope, checkpoint:1 });
    };
    assert.equal((await review()).consentCount,0);
    await consent("booker");
    await submit(409);
    await consent("attendee");
    assert.equal((await review()).consentCount,2);
    await link("outsider", { action:"read" },404);
    return { id, outing, link, submit, enqueue, coordinate, review };
  };
  const approve = async p => {
    const command=cmd("approve",{requestId:p.id,bookerId:booker,party:2});
    const receipt=await action("host",command,200,p.outing);
    assert.equal(receipt.outcome,"approved");
    assert.deepEqual(await action("host",command,200,p.outing),receipt);
    assert.equal((await p.link("attendee",{action:"read"})).wholePartyApproved,true);
    assert.equal((await call("booker","/roam/outings/"+p.outing)).remaining,1);
  };
  const compass = async (...active) => {
    for(const who of ["attendee","booker","outsider","manager"]) {
      const { outings } = await call(who,"/compass/roam-outings");
      assert.deepEqual(outings.map(row=>row.id).sort(),
        ["attendee","booker"].includes(who) ? active.map(p=>p.id).sort() : [],who);
    }
  };
  const work = () => runRoamCoordinator(client,manager,owner);
  const original=await propose(await publish("First"));
  const later=await propose(await publish("Later",120));
  for (const p of [original,later]) {
    assert.equal((await p.submit()).receipt.actionKey,p.id);
    await approve(p);
  }
  await compass(original,later);
  const next=await publish("Second");
  const staged=await propose(next);
  const queued=await staged.enqueue();
  const op={operation:queued.operation,review:(await owner.review(staged.id)).review};
  assert.equal((await owner.command(staged.id,"reserve",op)).state,"reserved");
  await staged.submit(409);
  const staleScope=(await original.coordinate("booker",{action:"proposal"})).scope;
  const withdrawal=cmd("withdraw",{requestId:original.id});
  const withdraw=()=>action("booker",withdrawal,200,original.outing);
  const released=await withdraw();
  assert.equal(released.outcome,"withdrawn");
  await compass(later);
  const migrate = file => spawnSync("psql", ["-XAtq","-v","ON_ERROR_STOP=1","-f",file],{encoding:"utf8"});
  const receiptUp = "src/migrations/4331_roam_request_receipt.sql";
  const receiptDown = "../../db/rollback/2026-12-16-4331-roam-request-receipt-rollback.sql";
  const mixedUp = "src/migrations/4332_trail_mixed_admission.sql";
  const claimUp = "src/migrations/4333_trail_dispatch_claim.sql", ownerUp = "src/migrations/4334_trail_dispatch_owner.sql";
  const claimDown = "../../db/rollback/2026-12-16-4333-trail-dispatch-claim-rollback.sql", ownerDown = "../../db/rollback/2026-12-16-4334-trail-dispatch-owner-rollback.sql";
  const retirementDown = "../../db/rollback/2026-12-17-4369-trail-retired-replacement-rollback.sql";
  const retirementUp = "src/migrations/4369_trail_retired_replacement.sql";
  const fundingDown = "../../db/rollback/2026-12-17-4354-trail-service-evidence-original-charge-rollback.sql";
  const fundingUp = "src/migrations/4354_trail_service_evidence_original_charge.sql";
  const generationDown = "../../db/rollback/2026-12-17-4368-trail-confirmed-generation-rollback.sql";
  const generationUp = "src/migrations/4368_trail_confirmed_generation.sql";
  const readerDown = "../../db/rollback/2026-12-17-4353-trail-mixed-native-payment-status-text-rollback.sql";
  const readerUp = "src/migrations/4353_trail_mixed_native_payment_status_text.sql";
  const mixedDown = "../../db/rollback/2026-12-16-4332-trail-mixed-admission-rollback.sql";
  const integrated = sql("select to_regclass('public.trail_mixed_recoveries') is not null")==="t";
  function install(file) {
    const result=migrate(file);
    assert.equal(result.status,0,result.stderr);
  }
  if (f.upgradeReplacements) {
    const before = () => sql(`select jsonb_agg(to_jsonb(l)-'retired_by_request' order by id) from roam_trip_links l where stop_id='${stop}'`);
    const history=before();
    install("src/migrations/4330_roam_trip_replacement_consent.sql");
    install(receiptUp);
    install(mixedUp);
    install(claimUp);
    install(ownerUp);
    assert.equal(before(),history);
    await compass(later);
    log("Migrated with a queued alternative and a withdrawn ancestor", {recordsPreserved:true});
  }
  const outcome=await work();
  const receipts = p => Number(sql(`select count(*) from roam_admission_receipts
    where outing_id='${p.outing}' and actor_id='${booker}' and action_key='${p.id}'`));
  log("Pre-withdrawal alternate on the same stop after original withdrawal",
    {outcome, priorConsents:2, newRequests:receipts(staged)});
  assert.equal(receipts(staged),0,"pre-withdrawal consent cannot submit an alternative");
  assert.equal(outcome,"fenced");
  await staged.submit(404);
  await staged.link("attendee",{action:"consent",checkpoint:1},404);
  await assert.rejects(owner.command(staged.id,"execute",op));
  assert.equal(await work(),"idle");
  const ancestry = sql(`select retired_by_request from roam_trip_links where id='${staged.id}'`);
  assert.equal(ancestry,original.id);
  assert.equal(sql(`select cardinality(consented) from roam_trip_links where id='${staged.id}'`),"2");
  const panel = await call("attendee","/roam/trips/"+trip);
  assert.ok(!panel.links.includes(staged.id));
  assert.ok(panel.links.includes(original.id) && panel.links.includes(later.id));
  assert.equal((await staged.coordinate("manager",{action:"reconcile",...op},409)).error,"review_selection_again");
  const newTripRevision = async title => {
    // Change only the trip title via the existing Trips kernel.
    const before = Number(sql(`select version from trips where id='${trip}'`));
    const command = {command_id:randomUUID(),actor_role:"user",idempotency_key:randomUUID(),
      correlation_id:randomUUID(),client_observed_at:new Date().toISOString(),
      actor_user_id:booker,trip_id:trip,type:"UPDATE_TRIP",payload:{patch:{title}}};
    const result=JSON.parse(sql(`set role service_role;select public.trip_kernel_execute('${JSON.stringify(command)}'::jsonb)`));
    assert.equal(result.ok,true,JSON.stringify(result));
    const after = Number(sql(`select version from trips where id='${trip}' and title='${title}'`));
    assert.equal(after,before+1);
    return after;
  };
  const changed=await newTripRevision("New trip title");
  await staged.submit(404);
  await compass(later);
  await original.coordinate("booker",{action:"delegate",checkpoint:1,scope:staleScope},409);
  await original.link("attendee",{action:"revoke"});
  await original.link("attendee",{action:"consent",checkpoint:1},409);
  assert.equal((await original.link("attendee",{action:"read"})).myConsent,false);
  await original.coordinate("booker",{action:"delegate",checkpoint:1,scope:staleScope},409);
  const second=await propose(next);
  const fresh=await second.enqueue();
  assert.deepEqual(await second.enqueue(),fresh);
  const pendingState=()=>sql(`select jsonb_agg(jsonb_build_array(to_jsonb(l),to_jsonb(j),to_jsonb(n)) order by l.id)
    from roam_trip_links l left join roam_core_jobs j on j.link=l.id
    left join roam_coord_operations n on n.operation=j.operation
    where l.stop_id='${stop}'`);
  const down = "../../db/rollback/2026-12-16-4330-roam-trip-replacement-consent-rollback.sql";
  const up = "src/migrations/4330_roam_trip_replacement_consent.sql";
  const rosterDown = "../../db/rollback/2026-12-16-4343-roam-trip-access-rollback.sql";
  const rosterUp = "src/migrations/4343_roam_trip_access.sql";
  const withdrawalDown = "../../db/rollback/2026-12-17-4363-roam-dispatch-withdrawal-rollback.sql";
  const withdrawalUp = "src/migrations/4363_roam_dispatch_withdrawal.sql";
  const rosterInstalled = !f.upgradeReplacements;
  // 4391 patches owners that 4363, 4348 and earlier restore. Take it off first and put it back last.
  const holdDown = "../../db/rollback/2026-12-18-4391-roam-withdrawal-hold-rollback.sql";
  const holdUp = "src/migrations/4391_roam_withdrawal_hold.sql";
  const holdInstalled = sql("select to_regprocedure('public.roam_my_withdrawals(uuid)') is not null")==="t";
  const expiryDown = "../../db/rollback/2026-12-27-4434-roam-unsent-expiry-rollback.sql";
  const expiryUp = "src/migrations/4434_roam_unsent_expiry.sql";
  const expiryInstalled = sql("select to_regprocedure('public.roam_end_unsubmitted(uuid,text)') is not null")==="t";
  const draftDown = "../../db/rollback/2026-12-16-4346-roam-draft-party-rollback.sql";
  const draftUp = "src/migrations/4346_roam_draft_party.sql";
  const hostDown = "../../db/rollback/2026-12-16-4348-trail-host-admission-rollback.sql";
  const hostUp = "src/migrations/4348_trail_host_admission.sql";
  const has = fn => sql(`select to_regprocedure('public.${fn}') is not null`)==="t";
  const hostInstalled = () => has("trail_host_admission_current(public.roam_parties)");
  const retirementInstalled = () => has("trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)");
  const setOwner = enabled => sql(`update feature_flags set enabled=${enabled} where flag='shared_moments_enabled'`);
  // Requests, jobs and reservations of this stop, and every seat, receipt and grant of the trip's parties.
  const stored = () => pendingState()+"\n"+["roam_parties","roam_admission_receipts","roam_delegations","roam_trip_coordinators"]
    .map(table=>sql(`select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from ${table} t`)).join("\n");
  const paused = /Pause the Roam owner/;
  const undrained = file => new RegExp(`Drain dispatch and resolve outstanding Roam requests before rolling back ${file}`);
  // Undo the reviewed files latest first and put them back. 4331 and 4332 refuse while a request is outstanding.
  // Then they stay installed, and everything around them must still come off and return without touching the request.
  const rehearse = drained => {
    const snapshot = stored();
    const same = () => assert.equal(stored(),snapshot);
    const refused = (file,reason) => {
      const rejected=migrate(file);
      assert.notEqual(rejected.status,0,file);
      assert.match(rejected.stderr,reason);
      same();
    };
    // Each script refuses while the owner is on, with all later files already gone.
    const undo = file => { setOwner(true); refused(file,paused); setOwner(false); install(file); same(); };
    const reapply = file => { install(file); same(); };
    // 4434 has to go first, and going it closes every request that still waits. So with 4434 installed nothing below it
    // is taken off here: beside a waiting request the order holds, and after the last one 4434 itself goes and returns.
    // The way below 4434 runs on a database that ends before 4428, and for every file in the migration crosswalk.
    if (expiryInstalled) {
      const order = () => {
        refused(holdDown,/Roll back 4434 before 4391/);
        refused(withdrawalDown,/Roll back 4434 before 4363/);
      };
      refused(expiryDown,paused);
      order();
      setOwner(false);
      try {
        order();
        if (drained) {
          // The time a request was queued goes with 4434 and is not invented again.
          const rows = () => stored().replace(/"(enqueued_at|unsent_reason)": (null|"[^"]*"),? ?/g,"").replaceAll(", }","}");
          const kept = rows();
          install(expiryDown);
          assert.equal(rows(),kept);
          install(expiryUp);
          assert.equal(rows(),kept);
        }
      } finally {
        setOwner(true);
      }
      log(drained ? "4434 went and returned while Roam was paused, and kept the drained requests"
        : "No rollback goes past 4434 beside a pending review", {integrated});
      return;
    }
    // An upgrade has no reader patches at first. The first rehearsal ends with them installed.
    const patched = integrated && sql(`select encode(sha256(convert_to(prosrc,'UTF8')),'hex')<>'76c0ea8028ef10ee064d3bdcaac35fecb4fee5960d9256039cd9a5071b75493e'
      from pg_proc where oid='public.trail_mixed_native(public.trail_mixed_recoveries)'::regprocedure`)==="t";
    if (integrated) assert.equal(patched,drained || !f.upgradeReplacements);
    const host = integrated && hostInstalled(), retirement = integrated && retirementInstalled();
    // The check of the order comes before the check of the pause.
    if (holdInstalled) refused(holdDown,paused);
    if (host) refused(hostDown,holdInstalled ? /Roll back 4391 before 4348/ : paused);
    if (rosterInstalled) {
      refused(withdrawalDown,holdInstalled ? /Roll back 4391 before 4363/ : retirement ? /Roll back 4369 before 4363/ : paused);
      refused(draftDown,paused);
      refused(rosterDown,paused);
    }
    if (integrated) {
      refused(ownerDown,paused);
      refused(claimDown,retirement ? /Roll back 4369 before 4333/ : host ? /Roll back 4348 before 4333/ : paused);
      refused(mixedDown,paused);
    }
    refused(receiptDown,host ? /Roll back 4348 before 4331/ : paused);
    refused(down,paused);
    setOwner(false);
    try {
      if (holdInstalled) undo(holdDown);
      if (retirement) {
        if (rosterInstalled) refused(withdrawalDown,/Roll back 4369 before 4363/);
        install(retirementDown);
        same();
      }
      if (patched) {
        // 4353 and 4368 patch the reader installed by 4332. Keep the owner paused while its legacy enum
        // comparison is present and put back the tested reader.
        refused(mixedDown,drained ? /Could not restore trail_mixed_native/ : undrained(4332));
        for (const file of [generationDown,fundingDown,readerDown]) { install(file); same(); }
      }
      if (host) {
        refused(claimDown,/Roll back 4348 before 4333/);
        undo(hostDown);
      }
      if (rosterInstalled) for (const file of [withdrawalDown,draftDown,rosterDown]) undo(file);
      if (integrated) {
        refused(receiptDown,drained ? /Roll back 4332 before 4331/ : undrained(4331));
        refused(claimDown,/Roll back 4334 before 4333/);
        undo(ownerDown);
        undo(claimDown);
        if (drained) undo(mixedDown);
        else refused(mixedDown,undrained(4332));
      }
      if (drained) undo(receiptDown);
      else refused(receiptDown,undrained(4331));
      undo(down);
      reapply(up);
      if (drained) reapply(receiptUp);
      if (integrated) {
        if (drained) reapply(mixedUp);
        for (const file of [claimUp,ownerUp,readerUp,fundingUp,generationUp]) reapply(file);
        assert.equal(sql(`select bool_and(not has_function_privilege(r,f,'EXECUTE'))
          from unnest(array['anon','authenticated','service_role']) r,
          unnest(array['trail_dispatch_current(uuid,uuid,uuid,uuid,text)',
            'trail_dispatch_digest(trail_mixed_recoveries,text,jsonb,jsonb)']) f`),"t");
      }
      if (rosterInstalled) for (const file of [rosterUp,draftUp]) reapply(file);
      if (host) reapply(hostUp);
      if (rosterInstalled) reapply(withdrawalUp);
      if (retirement) reapply(retirementUp);
      if (holdInstalled) reapply(holdUp);
    } finally {
      setOwner(true);
    }
    same();
    log(drained ? "Paused rollback and reapplication of every reviewed file kept the drained requests"
      : "Refused to roll the receipt checks back beside a pending review, and the files around them kept it",
      {integrated,uncertainAndFinal:Number(sql("select count(*) from roam_core_jobs where state='needs_review'"))});
  };
  assert.equal(sql(`select count(*) from roam_core_jobs where state='queued' and operation='${fresh.operation}'`),"1");
  rehearse(false);
  assert.equal(sql(`select bool_and(not has_function_privilege(r,f,'EXECUTE'))
      from unnest(array['anon','authenticated','service_role']) r,
      unnest(array['roam_request_recorded(uuid,jsonb)','roam_retire_competing_reviews(uuid,uuid,uuid)','roam_release_review_authority()','roam_review_open(roam_trip_links,roam_occurrences)']) f`),"t");
  await staged.submit(404);
  assert.equal(await newTripRevision("Final trip title"),changed+1);
  assert.deepEqual(await second.enqueue(),fresh);
  assert.equal((await second.review()).consentCount,2);
  log("Changing only the trip title twice and rolling back with a pending review", {
    earlierAuthority:false, latestConsentCount:2, pendingOperationPreserved:true, grantsPrivate:true,
  });
  assert.equal(await work(),"submitted");
  assert.equal(await work(),"idle");
  assert.equal(receipts(second),1);
  await compass(later);
  await approve(second);
  await compass(second,later);
  // A job whose permission was gone before its first reservation stays in needs_review. Its native operation is
  // fenced without a receipt, so it is final and the rollback must pass beside it.
  const uncertain = Number(sql("select count(*) from roam_core_jobs where state='needs_review'"));
  assert.equal(Number(sql(`select count(*) from roam_core_jobs j join roam_coord_operations n on n.principal=j.principal
    and n.operation=j.operation and n.link=j.link and n.review=j.review
    where j.state='needs_review' and j.lease is null and j.receipt is null and n.state='fenced' and n.receipt is null`)),uncertain);
  assert.equal(sql("select count(*) from roam_core_jobs where state='queued' or lease is not null"),"0");
  rehearse(true);
  await compass(second,later);
  assert.deepEqual(await withdraw(),released);
  assert.deepEqual((await second.review()).receipt,(await second.submit()).receipt);
  assert.deepEqual(await second.enqueue(),{...fresh,state:"submitted"});
  assert.equal(await work(),"idle");
  await compass(second,later);
  const thirdOuting=await publish("Third");
  const priorThird=await propose(thirdOuting);
  await action("host",cmd("end"),200,second.outing);
  await compass(later);
  await priorThird.submit(404);
  const third=await propose(thirdOuting);
  await third.submit();
  await approve(third);
  assert.deepEqual(await withdraw(),released);
  await compass(third,later);
  for(const p of [original,later,second,third]) {
    assert.equal(receipts(p),1);
    assert.equal((await p.link("booker",{action:"read"})).receipt.actionKey,p.id);
  }
  assert.equal(receipts(priorThird),0);
  for(const p of [original,second,later,third]) {
    assert.equal(sql(`select roam_seats_used('${p.outing}',now())`),[later,third].includes(p)?"2":"0");
  }
  log("Two successive replacements with ancestor replay and an independent later stop", {
    grantsPerNewLink:2, requestsPerAcceptedLink:1,
    earlierSeats:0, activeSeats:4, attendeeCalendarEntries:2, outsiderEntries:0,
  });
  // Have the authorized owner hold its transaction after release while the
  // API attempts a previously reviewed alternative on another connection.
  const contested = await propose(await publish("Contested"));
  const concurrentOuting=await publish("Racing proposal");
  const holder = spawn("psql", ["-XAtq","-v","ON_ERROR_STOP=1"],{stdio:["pipe","pipe","inherit"]});
  const waiting = once(holder.stdout, "data", {signal: AbortSignal.timeout(6000)});
  const exited = once(holder,"exit");
  const {key,...terms}=cmd("withdraw",{requestId:third.id});
  holder.stdin.write(`begin;set local role service_role;select pg_backend_pid(),
    roam_admission_command('${third.outing}','${booker}','${key}','${JSON.stringify(terms)}'::jsonb)->>'outcome';\n`);
  try {
    const [pid,result]=String((await waiting)[0]).trim().split("|");
    assert.match(pid,/^\d+$/);
    assert.equal(result,"withdrawn");
    const replyToNew = await call("booker","/roam/trip-links/"+randomUUID(), {
      action:"propose", stop, version:0, outing:concurrentOuting, checkpoint:1, people,
    },409);
    assert.equal(replyToNew.error,"review_selection_again");
    const concurrent=contested.submit(404).catch(e=>e);
    const until=Date.now()+5000;
    let blocked=false;
    while (!blocked && Date.now()<until) {
      blocked=sql(`select exists(select from pg_stat_activity a where datname=current_database()
        and ${pid}=any(pg_blocking_pids(a.pid)) and query like '%roam_trip_action%')`)==="t";
      if (!blocked) await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(blocked,true,"the delayed submit must reach the real row lock");
    holder.stdin.end("commit;\n");
    const reply=await concurrent;
    if (reply instanceof Error) throw reply;
    assert.equal(reply.error,"not_found");
  } finally {
    if (!holder.stdin.writableEnded) holder.stdin.end("rollback;\n");
    assert.equal((await exited)[0],0);
  }
  assert.equal(receipts(contested),0);
  await compass(later);
  assert.equal((await action("booker",{key,...terms},200,third.outing)).outcome,"withdrawn");
  log("A submit queued behind the original release cannot create a request", {blocked:true,newRequests:0});
  const postCommit = await propose(concurrentOuting);
  assert.equal((await postCommit.review()).consentCount,2);
  await action("host",cmd("end"),200,concurrentOuting);
  await action("host",cmd("end"),200,contested.outing);
  for (const p of [later,third]) await action("host",cmd("end"),200,p.outing);
  await action("host",cmd("end"),200,original.outing);

  const arriving=await propose(await publish("Arrival",-1));
  await arriving.submit();
  await approve(arriving);
  await action("host",cmd("start"),200,arriving.outing);
  const checkin=await action("booker",cmd("checkin",{requestId:arriving.id}),200,arriving.outing);
  assert.equal(checkin.outcome,"checked_in");
  await compass(arriving);
  const during=await propose(await publish("In service",12));
  await action("host",cmd("end"),200,arriving.outing);
  await during.submit(404);
  assert.equal(receipts(during),0);
  await compass();
  assert.equal(sql(`select state from roam_parties where request_id='${arriving.id}'`),"checked_in");
  assert.equal(receipts(arriving),1);
  await action("host",cmd("end"),200,during.outing);
  log("Ending a checked-in party kept its receipt and retired a competing review", {checkedIn:true,newRequests:0});
  const {exerciseRoster}=await import("./exercise_roster.mjs");
  await exerciseRoster({sql,log,call,trip,booker,attendee,manager,propose,publish,owner,approve,compass,
    action,cmd,work,receipts,install,migrate,rosterInstalled,rosterUp,rosterDown,draftUp,draftDown,withdrawalUp,withdrawalDown,
    retirementInstalled,retirementUp,retirementDown,holdInstalled,holdUp,holdDown});
  const {exerciseDraftParty}=await import("./exercise_draft_party.mjs");
  if (f.upgradeReplacements) {
    install(draftUp);
    // An upgrade starts the gateway with the previous function catalogue.
    // Probe a nonexistent link, retrying only a function missing from its cache.
    sql("notify pgrst, 'reload schema'");
    const probe = {actor:booker,link_key:randomUUID(),terms:{previous:randomUUID()}};
    const deadline = Date.now()+10000;
    let attempts = 0;
    for (;;) {
      attempts++;
      const {data,error} = await client.rpc("roam_replace_trip_draft",probe);
      if (!error) {
        assert.equal(data.error,"not_found");
        break;
      }
      assert.equal(error.code,"PGRST202",JSON.stringify(error));
      assert.ok(Date.now()<deadline,"PostgREST did not expose 4346 after schema reload");
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    log("Gateway recognized the new draft command after upgrade",{attempts});
  }
  await exerciseDraftParty({f,sql,log,call,trip,stop,propose,publish,owner,action,cmd,work,receipts,
    install,migrate,draftUp,draftDown,at});
  if (integrated) {
    // An upgrade adds the retirement worker only after the roster drill has
    // installed its native 4363 delegation fence.
    if (!retirementInstalled()) install(retirementUp);
    const {exerciseMixedDispatch}=await import("./exercise_mixed_dispatch.mjs");
    await exerciseMixedDispatch({sql,log,call,trip,stop,booker,manager,propose,publish,owner,compass,action,cmd,install,migrate,upgrade:f.upgradeReplacements,holdInstalled,holdUp,holdDown});
  }
}
