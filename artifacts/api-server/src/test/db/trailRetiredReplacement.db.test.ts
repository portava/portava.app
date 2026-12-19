import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { exec, HAVE_DB } from "./localDb.ts";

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
      VALUES ('${p.booking}','${p.buddy}','${actor}','2030-05-02',1,'Fixture City','walk','${trip}','2030-05-02 10:00+00',
        '${p.booking}',0,1,1,'${original ? "cancelled_by_buddy" : "requested"}','not_required',4,false,'Museum entrance');
    INSERT INTO rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,
      reservation,approval,valid_until,state,receipt)
      VALUES ('${p.rab}','${principal}','${actor}','${p.booking}','${p.rab}',repeat('a',64),1,0,'${p.buddy}',4,
        '${p.rab}','approval','2030-05-03 00:00+00','${original ? "confirmed" : "held"}',${original ? `'{"original":true}'` : "NULL"});
    INSERT INTO roam_occurrences(id,moment_id,host_id,cohosts,creation_terms,hold_seconds,reconfirm_seconds,meeting,
      capacity,starts_at,ends_at,request_until,decision_until,meet_until,allow_late,waitlist_enabled)
      VALUES ('${p.outing}',gen_random_uuid(),gen_random_uuid(),'{}','{}',60,60,'Museum entrance',3,
        '2030-05-02 10:00+00','2030-05-02 11:00+00','2030-05-02 08:00+00','2030-05-02 09:00+00','2030-05-02 10:15+00',false,true);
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
