import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// This is an unsubmitted, zero-fare Roam draft. A submitted request and any
// mixed or funded booking require their existing separate recovery owners.
export async function exerciseDraftParty({f,sql,log,call,trip,stop,propose,publish,owner,action,cmd,work,receipts,
  install,migrate,draftUp,draftDown,at}) {
  const {booker, attendee, manager, incoming} = f.users;
  sql(`insert into trip_members(trip_id,user_id,status) values ('${trip}','${incoming}','accepted')`);
  const sibling = await propose(await publish("Independent later walk",205));
  const siblingProof = (await sibling.submit()).receipt;
  const approve = (id,outing) => action("host",cmd("approve",{requestId:id,bookerId:booker,party:2}),200,outing);
  assert.equal((await approve(sibling.id,sibling.outing)).outcome,"approved");
  const prior = await propose(await publish("Traveler change",48));
  const job = await prior.enqueue();
  const old = {operation:job.operation,review:(await owner.review(prior.id)).review};
  assert.equal((await owner.command(prior.id,"reserve",old)).state,"reserved");
  const outing = prior.outing;
  const id = randomUUID();
  const request = {action:"propose",stop,version:0,outing,checkpoint:1,people:[booker,incoming]};
  const post = (key,role,body,status=200)=>call(role,"/roam/trip-links/"+key,body,status);
  const replace = {...request,action:"replace_party",previous:prior.id};
  const seats = p => Number(sql(`select roam_seats_used('${p.outing}',now())`));
  const calendar = async role => (await call(role,"/compass/roam-outings")).outings
    .filter(row=>[sibling.id,prior.id,id].includes(row.id)).map(row=>row.id).sort();
  const read = {action:"read"};
  const proof = () => sql(`select jsonb_agg(to_jsonb(l) order by id) from roam_trip_links l
    where l.id in ('${prior.id}','${sibling.id}','${id}')`);
  const before = proof();
  // The ordinary proposal route must not silently supersede an existing draft.
  await post(id,"booker",request,404);
  for (const role of ["attendee","incoming","manager","outsider"]) await post(id,role,replace,404);
  for (const patch of [
    {stop:randomUUID()}, {version:1}, {outing:sibling.outing}, {checkpoint:2},
    {people:[booker,attendee]}, {people:[booker,booker]}, {people:[booker,f.users.outsider]},
  ]) await post(id,"booker",{...replace,...patch},409);
  await post(prior.id,"booker",replace,409);
  await post(sibling.id,"booker",replace,409);
  assert.equal(proof(),before,"a refusal must leave the reserved review intact");
  assert.equal((await owner.command(prior.id,"reconcile",old)).state,"reserved");

  const [proposed, duplicate] = await Promise.all([post(id,"booker",replace),post(id,"booker",replace)]);
  assert.deepEqual(duplicate,proposed);
  assert.equal(proposed.id,id);
  assert.equal(proposed.consentCount,0);
  assert.equal(proposed.receipt,null);
  assert.deepEqual([...proposed.attendees].sort(),[booker,incoming].sort());
  const retry = await post(id,"booker",{...replace,people:[incoming,booker]});
  assert.deepEqual(retry,proposed);
  await post(randomUUID(),"booker",replace,409);
  await post(id,"booker",{...replace,people:[booker]},409);
  assert.equal(await work(),"fenced");
  await assert.rejects(owner.command(prior.id,"execute",old));
  await prior.submit(404);
  assert.equal(receipts(prior),0);
  assert.equal(seats(prior),0);
  assert.equal(sql(`select cardinality(consented) from roam_trip_links where id='${prior.id}' and retired_by_request='${id}'`),"2");
  assert.equal(sql(`select count(*) from roam_delegations where link='${prior.id}'`),"0");
  assert.equal(sql(`select state from roam_coord_operations where operation='${old.operation}'`),"fenced");
  assert.equal(sql(`select has_function_privilege('service_role','roam_replace_trip_draft(uuid,uuid,jsonb)','EXECUTE')
    and not has_function_privilege('authenticated','roam_replace_trip_draft(uuid,uuid,jsonb)','EXECUTE')
    and not has_function_privilege('anon','roam_replace_trip_draft(uuid,uuid,jsonb)','EXECUTE')`),"t");

  // The outgoing traveler cannot approve the new draft. A retry after
  // fresh consent must not clear or borrow a single decision.
  const consent = {action:"consent",checkpoint:1};
  await post(id,"attendee",read,404);
  await post(id,"attendee",consent,404);
  await post(id,"booker",{action:"submit"},409);
  await post(id,"booker",consent);
  const oneConsent = proof();
  const refusal = migrate(draftDown);
  assert.notEqual(refusal.status,0);
  assert.match(refusal.stderr,/Pause the Roam owner/);
  sql("update feature_flags set enabled=false where flag='shared_moments_enabled'");
  try {
    install(draftDown);
    assert.equal(sql("select to_regprocedure('public.roam_replace_trip_draft(uuid,uuid,jsonb)') is null"),"t");
    assert.equal(proof(),oneConsent);
    assert.equal(sql(`select retired_by_request='${id}' from roam_trip_links where id='${prior.id}'`),"t");
    install(draftUp);
    assert.equal(proof(),oneConsent);
  } finally {
    sql("update feature_flags set enabled=true where flag='shared_moments_enabled'");
  }
  await prior.submit(404);
  log("Paused rollback and reinstall kept the retired draft and one fresh approval",{committed:true});
  assert.equal((await post(id,"booker",replace)).consentCount,1);
  await post(id,"booker",{action:"submit"},409);
  await post(id,"incoming",consent);
  const submit = () => post(id,"booker",{action:"submit"});
  // A new attendee's independent commitment survives the party change.
  // Only their explicit withdrawal makes this time available.
  const conflict = await publish("Personal commitment",-1);
  assert.equal((await action("host",cmd("start"),200,conflict)).outcome,"started");
  const live = await call("incoming","/roam/live-plans",{opened:true,city:"Fixture City",party:1});
  const card = live.cards.find(row=>row.id===conflict);
  assert.ok(card);
  const join = cmd("request",{party:1,card:card.card});
  assert.equal((await action("incoming",join,200,conflict)).outcome,"pending");
  const accept = cmd("approve",{requestId:join.key,bookerId:incoming,party:1});
  assert.equal((await action("host",accept,200,conflict)).outcome,"approved");
  assert.equal((await post(id,"booker",{action:"submit"},409)).error,"other_commitment");
  assert.equal(receipts({id,outing}),0);
  assert.equal(seats({outing}),0);
  assert.equal(seats({outing:conflict}),1);
  assert.equal(seats(sibling),2);
  const leave = cmd("withdraw",{requestId:join.key});
  assert.equal((await action("incoming",leave,200,conflict)).outcome,"withdrawn");
  assert.equal(seats({outing:conflict}),0);
  await action("host",cmd("end"),200,conflict);
  log("Incoming traveler's separate booking blocked submission until explicit withdrawal",{
    blockedRequests:0,independentSeats:1,siblingSeats:2,
  });
  const admission = (await submit()).receipt;
  assert.equal(admission.actionKey,id);
  assert.deepEqual((await submit()).receipt,admission);
  await post(randomUUID(),"booker",{...replace,previous:id,people:[booker,attendee]},409);
  assert.equal((await approve(id,outing)).outcome,"approved");
  const fresh={id,outing};
  assert.equal(receipts(fresh),1);
  assert.equal(seats(fresh),2);
  assert.equal(seats(sibling),2);
  assert.deepEqual(await calendar("booker"),[sibling.id,id].sort());
  assert.deepEqual(await calendar("attendee"),[sibling.id]);
  assert.deepEqual(await calendar("incoming"),[id]);
  assert.deepEqual(await calendar("manager"),[]);
  assert.deepEqual(await calendar("outsider"),[]);

  const withdraw = cmd("withdraw",{requestId:id});
  const released = await action("booker",withdraw,200,outing);
  assert.equal(released.outcome,"withdrawn");
  assert.deepEqual(await action("booker",withdraw,200,outing),released);
  assert.equal(receipts(fresh),1);
  assert.equal(seats(fresh),0);
  assert.deepEqual((await post(id,"booker",read)).receipt,admission);
  assert.deepEqual(await calendar("incoming"),[]);
  assert.deepEqual(await calendar("booker"),[sibling.id]);
  assert.deepEqual(await calendar("attendee"),[sibling.id]);
  assert.deepEqual((await sibling.review()).receipt,siblingProof);
  assert.equal(receipts(sibling),1);
  assert.equal(seats(sibling),2);
  log("Changed a reserved draft traveler and retried across a lost response", {
    priorReceipts:0, carriedConsents:0, freshConsents:2, newReceipts:1, seatsBeforeWithdrawal:2,
    remainingSeats:0, unaffectedSeats:2, unaffectedCalendars:2, outsiderEntries:0,
  });
  // A stop edit changes the reviewed facts even if the original venue and
  // times later return. Keep a real, unrelated approved outing throughout.
  const item=randomUUID(), venue=randomUUID(), postId=randomUUID();
  sql(`insert into places(id,name,normalized_name,city) values ('${venue}','Second venue','second venue','Fixture City');
    insert into posts(id,author_id,canonical_place_id) values ('${postId}','${f.users.host}','${venue}');
    insert into trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private)
      values ('${item}','${trip}','${booker}','Second stop','${f.place}','${at(10)}','${at(145)}',false)`);
  function runCommand(type,payload) {
    const command = {command_id:randomUUID(),actor_role:"user",actor_user_id:booker,trip_id:trip,
      idempotency_key:randomUUID(),correlation_id:randomUUID(),client_observed_at:new Date().toISOString(),
      type,payload};
    const result=JSON.parse(sql(`set role service_role;select public.trip_kernel_execute('${JSON.stringify(command)}'::jsonb)`));
    assert.equal(result.ok,true,JSON.stringify(result));
  }
  function changeStop(version,patch) {
    runCommand("UPDATE_PLAN",{item_id:item,expected_plan_version:version,patch});
    assert.equal(Number(sql(`select version from trip_plan_items where id='${item}'`)),version+1);
  }
  async function invalidate(p,version,patch) {
    const job=await p.enqueue();
    const held={operation:job.operation,review:(await owner.review(p.id)).review};
    assert.equal((await owner.command(p.id,"reserve",held)).state,"reserved");
    changeStop(version,patch);
    await p.submit(404);
    await post(randomUUID(),"booker",{...replace,stop:item,version,previous:p.id,outing:p.outing},409);
    assert.equal(await work(),"fenced");
    await assert.rejects(owner.command(p.id,"execute",held));
    assert.equal(receipts(p),0);
    assert.equal(seats(p),0);
    assert.equal((await call("booker","/roam/trips/"+trip)).links.includes(p.id),false);
    assert.deepEqual((await sibling.review()).receipt,siblingProof);
    assert.equal(seats(sibling),2);
  }
  const firstDay=await propose(await publish("Before date change",60),item,0);
  await invalidate(firstDay,0,{starts_at:at(1450),ends_at:at(1585)});
  const nextDay=await propose(await publish("Next day",1500),item,1);
  await invalidate(nextDay,1,{place_id:venue});
  const nextVenue=await propose(await publish("Updated venue",1500,{placeId:venue,postId}),item,2);
  await invalidate(nextVenue,2,{place_id:f.place,starts_at:at(10),ends_at:at(145)});
  for (const stale of [firstDay,nextDay,nextVenue]) await stale.submit(404);
  const sameStop=await propose(firstDay.outing,item,3);
  await invalidate(sameStop,3,{status:"cancelled"});
  runCommand("ADD_PLAN",{title:"Replacement stop",place_id:f.place,starts_at:at(10),ends_at:at(145),
    location_is_private:false});
  const newItem=sql(`select id from trip_plan_items where trip_id='${trip}' and title='Replacement stop'`);
  assert.ok(newItem && newItem!==item);
  await post(randomUUID(),"booker",{...replace,stop:newItem,version:0,previous:sameStop.id,outing:firstDay.outing},409);
  const restored=await propose(firstDay.outing,newItem,0);
  const newProof=(await restored.submit()).receipt;
  assert.equal(newProof.actionKey,restored.id);
  assert.equal((await approve(restored.id,restored.outing)).outcome,"approved");
  assert.equal(seats(restored),2);
  assert.equal(receipts(restored),1);
  assert.equal(receipts(firstDay),0);
  for (const viewer of ["booker","attendee"]) {
    const rows=(await call(viewer,"/compass/roam-outings")).outings.map(row=>row.id);
    assert.ok(rows.includes(sibling.id) && rows.includes(restored.id));
    assert.ok([firstDay,nextDay,nextVenue,sameStop].every(p=>!rows.includes(p.id)));
  }
  assert.equal((await action("booker",cmd("withdraw",{requestId:restored.id}),200,restored.outing)).outcome,"withdrawn");
  assert.equal(seats(restored),0);
  assert.deepEqual((await restored.review()).receipt,newProof);
  assert.deepEqual((await sibling.review()).receipt,siblingProof);
  assert.equal(seats(sibling),2);
  log("Changed the day and venue, restored the details, then moved to a different stop",{
    fenced:4,staleRequests:0,freshApprovals:2,newRequests:1,preservedSeats:2,
  });
  for (const p of [nextVenue,nextDay,restored,sibling,prior]) await action("host",cmd("end"),200,p.outing);
}
