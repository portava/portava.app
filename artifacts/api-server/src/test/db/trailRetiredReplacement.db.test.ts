import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { exec, HAVE_DB } from "./localDb.ts";
import { bare, migration, rollback } from "./proposalFixtures.ts";
const NOW = Date.now(), day = (n: number) => new Date(NOW + n * 86_400_000).toISOString().slice(0, 10); // days from today: the coordinator and the outing lie ahead
// Real claim and native owners. Start with the abandoned second registration
// left by 4330, then vary the original release and the certainty of each leg.
const trip = randomUUID(),
  actor = randomUUID(),
  principal = randomUUID(),
  stop = randomUUID();
function pair() {
  return {
    id: randomUUID(),
    rab: randomUUID(),
    roam: randomUUID(),
    booking: randomUUID(),
    buddy: randomUUID(),
    outing: randomUUID(),
    link: randomUUID(),
  };
}
const first = pair(),
  next = pair();
function seed(p: ReturnType<typeof pair>) {
  const original = p === first;
  return `
    INSERT INTO trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,previous,status)
      VALUES ('${p.id}','${trip}',gen_random_uuid(),gen_random_uuid(),1,'${stop}','${actor}','${principal}',
        '${p.rab}','${p.roam}',${original ? "NULL" : "'" + first.id + "'"} ,'${original ? "completed" : "review_required"}');
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,trip_id,rab_starts_at,
      rab_request_id,rab_generation,rab_quote_version,group_size,status,payment_status,reviewed_total_minor,rab_quote_retired,rab_meeting_label)
      VALUES ('${p.booking}','${p.buddy}','${actor}','${day(400)}',1,'Fixture City','walk','${trip}','${day(400)} 10:00+00',
        '${p.booking}',0,1,1,'${original ? "cancelled_by_buddy" : "requested"}','not_required',4,false,'Museum entrance');
    INSERT INTO rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,
      reservation,approval,valid_until,state,receipt)
      VALUES ('${p.rab}','${principal}','${actor}','${p.booking}','${p.rab}',repeat('a',64),1,0,'${p.buddy}',4,
        '${p.rab}','approval','${day(401)} 00:00+00','${original ? "confirmed" : "held"}',${original ? `'{"original":true}'` : "NULL"});
    INSERT INTO roam_occurrences(id,moment_id,host_id,cohosts,creation_terms,hold_seconds,reconfirm_seconds,meeting,
      capacity,starts_at,ends_at,request_until,decision_until,meet_until,allow_late,waitlist_enabled)
      VALUES ('${p.outing}',gen_random_uuid(),gen_random_uuid(),'{}','{}',60,60,'Museum entrance',3,
        '${day(400)} 10:00+00','${day(400)} 11:00+00','${day(400)} 08:00+00','${day(400)} 09:00+00','${day(400)} 10:15+00',false,true);
    INSERT INTO roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people,retired_by_request)
      VALUES ('${p.link}','${stop}',0,'${p.outing}',1,'${actor}',ARRAY['${actor}']::uuid[],${original ? "NULL" : "'" + first.link + "'"});
    INSERT INTO roam_core_jobs(operation,link,principal,review) VALUES ('${p.roam}','${p.link}','${principal}',repeat('b',64));`;
}

function attempt(change = "", also = "") {
  return exec(`BEGIN;
    SET LOCAL session_replication_role=replica;
    INSERT INTO trip_plan_items(id,trip_id,title) VALUES ('${stop}','${trip}','Museum');
    INSERT INTO rab_source_contracts(kind,subject,principal,market,services,authority_reference)
      VALUES ('coordinator','${actor}','${principal}','Fixture City',ARRAY['walk'],'fixture');
    ${seed(first)}
    ${seed(next)}
    INSERT INTO roam_coord_operations(principal,operation,link,review,state)
      VALUES ('${principal}','${first.roam}','${first.link}',repeat('b',64),'fenced');
    ${change}
    SET LOCAL session_replication_role=origin;
    SET LOCAL ROLE service_role;
    SELECT trail_mixed_claim('${principal}',gen_random_uuid());
    SELECT trail_mixed_claim('${principal}',gen_random_uuid());
    RESET ROLE;
    SELECT jsonb_build_object(
      'original',(SELECT receipt FROM rab_owner_operations WHERE id='${first.rab}'),
      'state',(SELECT state FROM rab_owner_operations WHERE id='${next.rab}'),
      'job',(SELECT state FROM roam_core_jobs WHERE operation='${next.roam}'),
      'history',(SELECT registration->>'id' FROM trail_retired_replacements WHERE id='${next.id}'),
      'active',EXISTS(SELECT FROM trail_mixed_recoveries WHERE previous='${first.id}'));
    ${also}
    ROLLBACK;`).map((row) => JSON.parse(row));
}

it(
  "fences only the unused replacement and preserves original receipts across claim retries",
  { skip: !HAVE_DB },
  () => {
    assert.deepEqual(attempt(), [
      { waiting: true },
      {},
      { original: { original: true }, state: "no_effect", job: "fenced", history: next.id, active: false },
    ]);
  },
);

it(
  "retires a replacement whose review a withdrawal ended, also when that ending is only recorded",
  { skip: !HAVE_DB },
  () => {
    // Storing the ending checks the review's booker, so this one needs a profile.
    const unstored = `INSERT INTO profiles(id,handle,name) VALUES ('${actor}','${actor.slice(0, 8)}','Traveler'); UPDATE roam_trip_links SET retired_by_request=NULL WHERE id='${next.link}';`;
    const ended = (by: string) => `${unstored} INSERT INTO roam_review_endings(review,ended_by) VALUES ('${next.link}','${by}');`;
    assert.deepEqual(attempt(ended(first.link), `SELECT jsonb_build_array(retired_by_request,(SELECT count(*) FROM roam_review_endings WHERE review='${next.link}'))
      FROM roam_trip_links WHERE id='${next.link}';`).slice(2), [
      { original: { original: true }, state: "no_effect", job: "fenced", history: next.id, active: false },
      [first.link, 0],
    ]);
    // Ended by some other request, it says nothing about this pair.
    assert.equal(attempt(ended(randomUUID()))[2].active, true);
  },
);

it(
  "retains the slot on incomplete release, uncertain effects, changed scope or missing authority",
  { skip: !HAVE_DB },
  () => {
    for (const change of [
      `DELETE FROM roam_coord_operations WHERE operation='${first.roam}';`,
      `UPDATE rent_buddy_bookings SET status='scheduled' WHERE id='${first.booking}';`,
      `UPDATE rent_buddy_bookings SET payment_status='pending' WHERE id='${next.booking}';`,
      `UPDATE rab_owner_operations SET receipt='{}' WHERE id='${next.rab}';`,
      `UPDATE trail_mixed_recoveries SET roam_dispatch_digest=decode('12','hex') WHERE id='${next.id}';`,
      `UPDATE roam_trip_links SET retired_by_request=NULL WHERE id='${next.link}';`,
      `UPDATE rab_source_contracts SET enabled=false WHERE principal='${principal}';`,
      `INSERT INTO roam_coord_operations(principal,operation,link,review,state)
      VALUES ('${principal}','${next.roam}','${next.link}',repeat('b',64),'reserved');`,
    ]) {
      assert.deepEqual(
        attempt(change)[2],
        { original: { original: true }, state: "held", job: "queued", history: null, active: true },
        change,
      );
    }
  },
);

// 4434 is on top of 4429, and its rollback asks for the pause.
const REAPPROVAL = bare(migration(4429)), BEFORE = `INSERT INTO feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false)
  ON CONFLICT(flag) DO UPDATE SET enabled=false; ${bare(rollback(4434))} ${bare(rollback(4429))}`;
it("4429 (D8-2): a replacement that was moved to a new review can still be retired, once everything earlier is fenced for good", { skip: !HAVE_DB }, () => {
  const RETIRED = { original: { original: true }, state: "no_effect", job: "fenced", history: next.id, active: false };
  const KEPT = { original: { original: true }, state: "held", job: "queued", history: null, active: true };
  const earlier = randomUUID();
  /** What a withdrawal and a second dispatch leave on the replacement's link: the earlier job and its reservation. */
  const moved = (job = "'fenced',NULL,NULL", reservation: string | null = "'fenced',NULL") => `
    INSERT INTO roam_core_jobs(operation,link,principal,review,state,lease,receipt) VALUES ('${earlier}','${next.link}','${principal}',repeat('c',64),${job});
    ${reservation === null ? "" : `INSERT INTO roam_coord_operations(principal,operation,link,review,state,receipt) VALUES ('${principal}','${earlier}','${next.link}',repeat('c',64),${reservation});`}`;
  const result = (change: string, layer = "") => attempt(`${change} ${layer}`)[2];
  assert.deepEqual(result(moved(), BEFORE), KEPT, "CONTROL: 4369 keeps it for good");
  assert.deepEqual(result(moved("'fenced',NULL,NULL", null), BEFORE), KEPT, "CONTROL: also when nothing was reserved");
  assert.deepEqual(result(moved()), RETIRED);
  assert.deepEqual(result(moved("'fenced',NULL,NULL", null)), RETIRED);
  assert.deepEqual(result(""), RETIRED, "a replacement that was never moved, as before");
  for (const [what, change] of [
    ["the earlier job is still queued", moved("'queued',NULL,NULL")],
    ["the earlier job has a worker", moved("'fenced',gen_random_uuid(),NULL")],
    ["the earlier job was sent", moved("'submitted',NULL,'{}'")],
    ["the earlier job has a receipt", moved("'fenced',NULL,'{}'")],
    ["the earlier job needs a person", moved("'needs_review',NULL,NULL")],
    ["the earlier reservation is open", moved("'fenced',NULL,NULL", "'reserved',NULL")],
    ["the earlier reservation was sent", moved("'fenced',NULL,NULL", "'submitted','{}'")],
    ["the earlier reservation has a receipt", moved("'fenced',NULL,NULL", "'fenced','{}'")],
    ["its own operation was fenced", `${moved()} INSERT INTO roam_coord_operations(principal,operation,link,review,state) VALUES ('${principal}','${next.roam}','${next.link}',repeat('b',64),'fenced');`],
  ] as const) assert.deepEqual(result(change), KEPT, what);
  assert.deepEqual(result(moved(), BEFORE + REAPPROVAL), RETIRED, "after a rollback it can be installed again");
});

it("keeps the archive and internal transition private", { skip: !HAVE_DB }, () => {
  assert.deepEqual(
    exec(`SELECT relrowsecurity AND NOT EXISTS(
    SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r
    WHERE has_table_privilege(r,oid,'SELECT,INSERT,UPDATE,DELETE')
    OR has_function_privilege(r,'public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)','EXECUTE')
    OR has_function_privilege(r,'public.trail_guard_retired_replacement()','EXECUTE'))
    FROM pg_class WHERE oid='public.trail_retired_replacements'::regclass;`),
    ["t"],
  );
});

const pairedExpiry = readFileSync(new URL("./fixtures/bookingPairedExpiryRehearsal.sql", import.meta.url), "utf8");

function rehearsal(change = "", age?: string, revoke = "") {
  // Seed the two native owners exactly as in the existing retirement tests.
  // The transaction restores the installed definitions even on a failed assertion.
  const agePair = age === undefined ? "" : `
    ALTER TABLE trail_mixed_recoveries DISABLE TRIGGER trail_pair_clock;
    UPDATE trail_mixed_recoveries SET enqueued_at=clock_timestamp()-interval '${age}' WHERE id='${next.id}';
    ALTER TABLE trail_mixed_recoveries ENABLE TRIGGER trail_pair_clock;`;
  return exec(`BEGIN;
    ${age === undefined ? "" : pairedExpiry}
    SET LOCAL session_replication_role=replica;
    INSERT INTO trip_plan_items(id,trip_id,title) VALUES ('${stop}','${trip}','Museum');
    ${seed(first)}
    ${seed(next)}
    UPDATE trail_mixed_recoveries SET previous=NULL,status='pending' WHERE id='${next.id}';
    INSERT INTO profiles(id,handle,name) VALUES
      ('${principal}','pair_${principal.slice(0,8)}','Coordinator'),('${actor}','actor_${actor.slice(0,8)}','Booker');
    INSERT INTO trips(id,owner_id,title,destination_city) VALUES ('${trip}','${actor}','Pair','Fixture City');
    INSERT INTO roam_trip_coordinators(trip,principal,expires_at) VALUES ('${trip}','${principal}','${day(365)}');
    INSERT INTO rab_source_contracts(kind,subject,principal,market,services,authority_reference)
      VALUES ('coordinator','${actor}','${principal}','Fixture City',ARRAY['walk'],'fixture');
    INSERT INTO rab_source_contracts(kind,subject,principal,market,services,authority_reference)
      VALUES ('central_payer','${actor}','${next.buddy}','Fixture City',ARRAY['walk'],'test payer');
    INSERT INTO rab_payer_reservations(operation,booking_id,issuer,coordinator,payer,effect,review,reservation,approval,amount_minor,currency,valid_until)
      SELECT id,booking_id,'${next.buddy}',issuer,payer,effect,review,reservation,approval,amount_minor,'USD',valid_until
      FROM rab_owner_operations WHERE id='${next.rab}';
    INSERT INTO roam_delegations(link,principal,review,generation)
      VALUES ('${next.link}','${principal}',repeat('b',64),gen_random_uuid());
    ${change}
    SET LOCAL session_replication_role=origin;
    ${age === undefined ? pairedExpiry : agePair}
    ${revoke}
    DO $verify$ BEGIN
      IF EXISTS (SELECT FROM trail_mixed_recoveries m JOIN roam_delegations d ON d.link='${next.link}'
          WHERE m.id='${next.id}' AND m.stopped_for IN ('expired','revoked'))
      THEN RAISE EXCEPTION 'closed pair retained delegation'; END IF;
    END $verify$;
    SET LOCAL ROLE service_role;
    SELECT trail_mixed_claim('${principal}',gen_random_uuid());
    SELECT trail_mixed_claim('${principal}',gen_random_uuid());
    RESET ROLE;
    SELECT jsonb_build_object('reason',m.stopped_for,'lease',m.lease IS NOT NULL,
      'capped',m.due<=m.enqueued_at+interval '15 minutes','buddy',a.state,'receipt',a.receipt,
      'roam',j.state,'original',(SELECT status FROM trail_mixed_recoveries WHERE id='${first.id}'))
    FROM trail_mixed_recoveries m JOIN rab_owner_operations a ON a.id=m.rab
    JOIN roam_core_jobs j ON j.operation=m.roam WHERE m.id='${next.id}';
    ROLLBACK;`).map(row => JSON.parse(row));
}

it("paired cutover expires an unused pair of unknown age and preserves the completed original", {skip: !HAVE_DB}, () => {
  assert.deepEqual(rehearsal(), [{}, {}, {reason:"expired",lease:false,capped:null,buddy:"no_effect",receipt:null,roam:"needs_review",original:"completed"}]);
});

it("paired recovery expires both unused legs at 15 minutes and cannot be reclaimed", {skip: !HAVE_DB}, () => {
  assert.deepEqual(rehearsal("", "15 minutes"), [{waiting:true}, {}, {reason:"expired",lease:false,capped:false,buddy:"no_effect",receipt:null,roam:"needs_review",original:"completed"}]);
});

it("a renewed lease cannot extend the original paired deadline", {skip: !HAVE_DB}, () => {
  const [, second, row] = rehearsal("", "14 minutes 45 seconds");
  assert.deepEqual(second, {});
  assert.deepEqual(row, {reason:null,lease:true,capped:true,buddy:"held",receipt:null,roam:"queued",original:"completed"});
});

it("a partial booking or payment is held for reconciliation without changing either owner", {skip: !HAVE_DB}, () => {
  for (const change of [
    `UPDATE rent_buddy_bookings SET payment_status='authorized' WHERE id='${next.booking}'`,
    `UPDATE trail_mixed_recoveries SET status='partial' WHERE id='${next.id}'`,
    `UPDATE trail_mixed_recoveries SET roam_dispatch_claim=gen_random_uuid() WHERE id='${next.id}'`,
  ]) {
    for (const age of [undefined, "1 minute", "16 minutes"]) {
      const [, second, row] = rehearsal(change+";", age);
      assert.deepEqual(second, {});
      assert.deepEqual(row, {reason:"reconciliation",lease:false,capped:age===undefined?null:false,buddy:"held",receipt:null,roam:"queued",original:"completed"});
    }
  }
});

it("a confirmed Buddy receipt survives paired expiry even when its booking has since changed", {skip: !HAVE_DB}, () => {
  const [, second, row] = rehearsal(`UPDATE rab_owner_operations SET state='confirmed',receipt='{"committed":true}' WHERE id='${next.rab}';`, "17 minutes");
  assert.deepEqual(second, {});
  assert.deepEqual(row, {reason:"reconciliation",lease:false,capped:false,buddy:"confirmed",receipt:{committed:true},roam:"queued",original:"completed"});
});

it("missing Roam evidence or a changed price cannot authorize automatic release", {skip: !HAVE_DB}, () => {
  for (const change of [
    `DELETE FROM roam_trip_links WHERE id='${next.link}';`,
    `UPDATE rent_buddy_bookings SET reviewed_total_minor=5 WHERE id='${next.booking}';`,
  ]) {
    const [, second, row] = rehearsal(change, "16 minutes");
    assert.deepEqual(second, {});
    assert.deepEqual(row, {reason:"reconciliation",lease:false,capped:false,buddy:"held",receipt:null,roam:"queued",original:"completed"});
  }
});

it("the paired cutover function cannot be invoked directly by a client or worker", {skip: !HAVE_DB}, () => {
  assert.deepEqual(exec(`BEGIN;
    ${pairedExpiry}
    SELECT role_name,has_function_privilege(role_name,'public.trail_stop_pair(uuid,boolean,boolean)','EXECUTE')
      OR has_function_privilege(role_name,'public.trail_pair_sent(public.trail_mixed_recoveries)','EXECUTE')
    FROM unnest(ARRAY['anon','authenticated','service_role']) role_name;
    ROLLBACK;`), ["anon|f","authenticated|f","service_role|f"]);
});

it("revoking either coordinator ends the pair permanently, unless a payment needs reconciliation", {skip: !HAVE_DB}, () => {
  for (const revoke of [
    `UPDATE roam_trip_coordinators SET expires_at=now() WHERE trip='${trip}';
     UPDATE roam_trip_coordinators SET expires_at='${day(365)}' WHERE trip='${trip}';`,
    `UPDATE rab_source_contracts SET enabled=false WHERE subject='${actor}';
     UPDATE rab_source_contracts SET enabled=true WHERE subject='${actor}';`,
  ]) {
    const [firstTry, nextTry, closed] = rehearsal("", "1 minute", revoke);
    assert.deepEqual([firstTry,nextTry], [{},{}]);
    assert.deepEqual(closed, {reason:"revoked",lease:false,capped:false,buddy:"no_effect",receipt:null,roam:"needs_review",original:"completed"});
    const [, , paid] = rehearsal(`UPDATE rent_buddy_bookings SET payment_status='captured' WHERE id='${next.booking}';`, "1 minute", revoke);
    assert.deepEqual(paid, {reason:"reconciliation",lease:false,capped:false,buddy:"held",receipt:null,roam:"queued",original:"completed"});
  }
});

it("a changed Roam coordinator ends the members' approval of an unsent pair; expiry, renewal and the Buddy side keep it", {skip: !HAVE_DB}, () => {
  // An open link: a retired one is out of scope for good, whatever was approved on it.
  const consent = `UPDATE roam_trip_links SET consented=people,retired_by_request=NULL WHERE id='${next.link}';`;
  const approvals = (kept: boolean) => `DO $approvals$ BEGIN
    IF (SELECT consented=people FROM roam_trip_links WHERE id='${next.link}') IS DISTINCT FROM ${kept}
      OR (SELECT consented='{}' FROM roam_trip_links WHERE id='${next.link}') IS DISTINCT FROM ${!kept}
    THEN RAISE EXCEPTION 'member approvals: expected kept=${kept}'; END IF; END $approvals$;`;
  const remove = `DELETE FROM roam_trip_coordinators WHERE trip='${trip}';`;
  const stopPair = `DO $expire$ BEGIN PERFORM trail_stop_pair('${next.id}'); END $expire$;`;
  const stopped = {reason:"revoked",lease:false,capped:false,buddy:"no_effect",receipt:null,roam:"needs_review",original:"completed"};
  for (const change of [
    `UPDATE roam_trip_coordinators SET principal='${actor}' WHERE trip='${trip}';`,
    remove,
    `${remove} INSERT INTO roam_trip_coordinators(trip,principal,expires_at) VALUES ('${trip}','${principal}','${day(365)}');`,
    `UPDATE roam_trip_coordinators SET expires_at=now() WHERE trip='${trip}';
     UPDATE roam_trip_coordinators SET expires_at='${day(365)}' WHERE trip='${trip}';`,
  ]) assert.deepEqual(rehearsal(consent, "1 minute", change + approvals(false))[2], stopped);
  // A payment under way holds both owners for reconciliation. The members' approval ends all the same.
  assert.deepEqual(rehearsal(`${consent} UPDATE rent_buddy_bookings SET payment_status='captured' WHERE id='${next.booking}';`, "1 minute", remove + approvals(false))[2],
    {...stopped,reason:"reconciliation",buddy:"held",roam:"queued"});
  // The pair ran out first, which keeps the approval. A coordinator who changes later still ends it.
  assert.equal(rehearsal(consent, "16 minutes", stopPair + approvals(true) + remove + approvals(false))[2].reason, "expired");
  for (const same of [
    `UPDATE roam_trip_coordinators SET expires_at='${day(700)}' WHERE trip='${trip}';`,
    `UPDATE rab_source_contracts SET enabled=false WHERE subject='${actor}' AND kind='coordinator';`,
  ]) assert.doesNotThrow(() => rehearsal(consent, "1 minute", same + approvals(true)));
  // The same coordinator renewed after the permission had already run out.
  assert.doesNotThrow(() => rehearsal(`${consent} UPDATE roam_trip_coordinators SET expires_at=now()-interval '1 minute' WHERE trip='${trip}';`, "1 minute",
    `UPDATE roam_trip_coordinators SET expires_at='${day(365)}' WHERE trip='${trip}';` + approvals(true)));
  // A request that was sent is the admission owner's.
  assert.doesNotThrow(() => rehearsal(`${consent} UPDATE roam_trip_links SET receipt='{"outcome":"pending"}' WHERE id='${next.link}';`, "1 minute", remove + approvals(true)));
});

it("a paired permit cannot outlive the original deadline or a lost lease at either native write", {skip: !HAVE_DB}, () => {
  const lease = `UPDATE trail_mixed_recoveries SET lease=gen_random_uuid(),due=clock_timestamp()+interval '30 seconds' WHERE id='${next.id}';`;
  const begin = `UPDATE rab_owner_operations SET state='executing' WHERE id='${next.rab}';`;
  const finish = `UPDATE rab_owner_operations SET state='confirmed',receipt='{"committed":true}' WHERE id='${next.rab}';`;
  const reserve = `INSERT INTO roam_coord_operations(principal,operation,link,review,state)
    VALUES ('${principal}','${next.roam}','${next.link}',repeat('b',64),'reserved');`;
  const submit = `UPDATE roam_coord_operations SET state='submitted' WHERE operation='${next.roam}';`;
  for (const [before, effect] of [["", begin], [begin, finish], ["", reserve], [reserve, submit]]) {
    // Both writes work while the lease is current. Only the time/lease changes below.
    assert.doesNotThrow(() => rehearsal("", "1 minute", lease + before + effect));
    for (const stale of [
      `UPDATE trail_mixed_recoveries SET lease=NULL WHERE id='${next.id}';`,
      `UPDATE trail_mixed_recoveries SET due=now()-interval '1 second' WHERE id='${next.id}';`,
      `ALTER TABLE trail_mixed_recoveries DISABLE TRIGGER trail_pair_clock;
       UPDATE trail_mixed_recoveries SET enqueued_at=now()-interval '15 minutes' WHERE id='${next.id}';
       ALTER TABLE trail_mixed_recoveries ENABLE TRIGGER trail_pair_clock;`,
      // The earlier native deadlines, one at a time, while the 15 minutes and the lease still last.
      // On a Buddy write the payer's own evidence already ends with the Buddy attestation.
      ...[...(effect === reserve || effect === submit ? [`rab_owner_operations SET valid_until=now()-interval '1 second' WHERE id='${next.rab}'`] : []),
        `rent_buddy_bookings SET rab_starts_at=now()-interval '1 second' WHERE id='${next.booking}'`,
        `roam_trip_coordinators SET expires_at=now()-interval '1 second' WHERE trip='${trip}'`,
        `roam_delegations SET approved_until=now()-interval '1 second' WHERE link='${next.link}'`,
        `roam_occurrences SET request_until=now()-interval '1 second' WHERE id='${next.outing}'`,
      ].map((set) => `SET LOCAL session_replication_role=replica; UPDATE ${set}; SET LOCAL session_replication_role=origin;`),
    ]) {
      assert.throws(() => rehearsal("", "1 minute", lease + before + stale + effect), /ERROR:  paired_recovery_requires_review/);
    }
  }
});

it("a retry cannot move the enqueue time or reopen a stopped pair", {skip: !HAVE_DB}, () => {
  assert.throws(() => rehearsal("", "1 minute",
    `UPDATE trail_mixed_recoveries SET enqueued_at=clock_timestamp() WHERE id='${next.id}';`), /ERROR:  immutable_pair_enqueue_time/);
  assert.throws(() => rehearsal("", undefined,
    `UPDATE trail_mixed_recoveries SET stopped_for=NULL,due=now() WHERE id='${next.id}';`), /ERROR:  pair_requires_review/);
});
