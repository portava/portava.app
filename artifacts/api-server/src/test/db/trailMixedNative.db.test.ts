import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { exec, HAVE_DB, scalar } from "./localDb.ts";

// Run the installed owner against the migrated enums. In-memory worker fixtures
// deliberately use text payment labels and cannot catch PostgreSQL 22P02.
it("plans the installed native reader even with no matching recovery", {skip: !HAVE_DB}, () => {
  assert.equal(scalar("SELECT public.trail_mixed_native(NULL::public.trail_mixed_recoveries) IS NULL"), "t");
});

it("keeps the native reader restricted to the service and its owner", {skip: !HAVE_DB}, () => {
  assert.deepEqual(exec(`SELECT role_name,has_function_privilege(role_name,
    'public.trail_mixed_native(public.trail_mixed_recoveries)', 'EXECUTE')
    FROM unnest(ARRAY['anon','authenticated','service_role']) role_name`),
    ["anon|f","authenticated|f","service_role|t"]);
});

it("pins the 4331 finish body and separates service completion from internal receipt checks", {skip: !HAVE_DB}, () => {
  // 4309 body with the single 4331 substitution, including SQL whitespace.
  assert.equal(scalar(`SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
    WHERE oid='public.roam_core_finish(uuid,uuid,text,jsonb)'::regprocedure AND prosecdef`),
  "c248bae09b7bed056875a4724262b8ca9c2138d79b1383abfcef13bbcadc4426");
  assert.deepEqual(exec(`SELECT r,has_function_privilege(r,'public.roam_core_finish(uuid,uuid,text,jsonb)','EXECUTE'),
    has_function_privilege(r,'public.roam_request_recorded(uuid,jsonb)','EXECUTE')
    FROM unnest(ARRAY['anon','authenticated','service_role']) r ORDER BY r`),
  ["anon|f|f","authenticated|f|f","service_role|t|f"]);
});

it("separates service release from the original payment and retains the confirmed receipt", {skip: !HAVE_DB}, () => {
  const id = randomUUID(), booker = randomUUID(), trip = randomUUID(), principal = randomUUID();
  const rab = randomUUID(), booking = randomUUID(), buddy = randomUUID(), roam = randomUUID();
  const outing = randomUUID(), link = randomUUID(), stop = randomUUID();
  // Simulate prior external outcomes in a rolled-back fixture only. Restore
  // normal triggers before every read. Neither owner function is replaced.
  const read = `
    SET LOCAL session_replication_role = origin;
    SELECT public.trail_mixed_native(m) FROM public.trail_mixed_recoveries m WHERE id='${id}';`;
  // Another party on the same outing that names the booker: its state, its limit, whether the booker left it, and whether
  // that keeps the original party's place taken. A review nobody sent takes nobody's place, nor does a request that somebody
  // else made under the id of a review.
  const friend = randomUUID(), otherLink = randomUUID(), stranger = randomUUID();
  const others: Array<[state: string, deadline: string, freed: boolean, taken: boolean, made?: "unsent" | "by somebody else"]> = [
    ["pending", "1 hour", false, false, "unsent"], ["approved", "1 hour", false, false, "by somebody else"],
    ["approved", "1 hour", false, true], ["approved", "1 hour", true, false], ["reconfirm", "1 hour", false, true], ["reconfirm", "1 hour", true, false],
    ["reconfirm", "-1 second", false, false], ["pending", "-1 second", false, false], ["pending", "1 hour", false, true],
    ["checked_in", "-1 second", false, true], ["checked_in", "-1 second", true, false], ["withdrawn", "1 hour", false, false],
  ];
  const labels = ["not_required", "pending", "authorized", "captured", "partial", "refunded", "failed"];
  const rows = exec(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam)
      VALUES ('${id}','${trip}',gen_random_uuid(),gen_random_uuid(),1,'${stop}','${booker}','${principal}','${rab}','${roam}');
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,trip_id,rab_starts_at,
      rab_generation,rab_quote_version,group_size,status,payment_status,reviewed_total_minor,rab_quote_retired,rab_meeting_label)
      VALUES ('${booking}','${buddy}','${booker}','2030-05-02',1,'Fixture City','walk','${trip}','2030-05-02 10:00+00',
        1,1,1,'scheduled','captured',100,false,'Museum entrance');
    INSERT INTO rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,
      reservation,approval,valid_until,state,receipt)
      VALUES ('${rab}','${principal}','${booker}','${booking}','confirm',repeat('a',64),1,1,'${buddy}',100,
        'reservation','approval','2030-05-03 00:00+00','confirmed',jsonb_build_object('operation','${rab}'));
    INSERT INTO trip_plan_items(id,trip_id,title) VALUES ('${stop}','${trip}','Museum');
    INSERT INTO roam_occurrences(id,moment_id,host_id,cohosts,creation_terms,hold_seconds,reconfirm_seconds,meeting,
      capacity,starts_at,ends_at,request_until,decision_until,meet_until,allow_late,waitlist_enabled)
      VALUES ('${outing}',gen_random_uuid(),gen_random_uuid(),'{}','{}',60,60,'Museum entrance',3,
        '2030-05-02 10:00+00','2030-05-02 11:00+00','2030-05-02 08:00+00','2030-05-02 09:00+00','2030-05-02 10:15+00',false,true);
    INSERT INTO roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)
      VALUES ('${link}','${stop}',0,'${outing}',1,'${booker}',ARRAY['${booker}']::uuid[]);
    INSERT INTO roam_core_jobs(operation,link,principal,review) VALUES ('${roam}','${link}','${principal}',repeat('b',64));
    ${read}
    SET LOCAL session_replication_role = replica;
    UPDATE rent_buddy_bookings SET status='cancelled_by_buddy' WHERE id='${booking}';
    INSERT INTO roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline)
      VALUES ('${outing}','${booker}','${link}',1,'withdrawn',1,'2030-05-02 10:15+00');
    ${read}
    ${others.map(([state,deadline,freed,,made]) => `
      SET LOCAL session_replication_role = replica;
      INSERT INTO roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people,receipt)
        VALUES ('${otherLink}','${stop}',1,'${outing}',1,'${friend}',ARRAY['${friend}','${booker}']::uuid[],${made === "unsent" ? "NULL" : "'{}'"});
      INSERT INTO roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline)
        VALUES ('${outing}','${made === "by somebody else" ? stranger : friend}','${otherLink}',2,'${state}',1,clock_timestamp()+interval '${deadline}');
      ${freed ? `INSERT INTO roam_consent_withdrawals(link,person) VALUES ('${otherLink}','${booker}');` : ""}
      ${read}
      SET LOCAL session_replication_role = replica;
      DELETE FROM roam_consent_withdrawals WHERE link='${otherLink}';
      DELETE FROM roam_parties WHERE request_id='${otherLink}'; DELETE FROM roam_trip_links WHERE id='${otherLink}';`).join("")}
    SET LOCAL session_replication_role = replica;
    UPDATE rab_owner_operations SET state='no_effect',receipt=NULL WHERE id='${rab}';
    ${labels.map(label => `
      SET LOCAL session_replication_role = replica;
      UPDATE rent_buddy_bookings SET status='declined',payment_status='${label}' WHERE id='${booking}';
      ${read}`).join("")}
    ROLLBACK;`).map(line => JSON.parse(line));
  assert.equal(rows.length, 2 + others.length + labels.length);
  const [active, cancelled] = rows, elsewhere = rows.slice(2, 2 + others.length), noEffect = rows.slice(2 + others.length);
  assert.deepEqual(elsewhere.map(row => row.roamReleased), others.map(([, , , taken]) => !taken));
  assert.equal(active.assigned, true);
  assert.equal(active.rabReleased, false);
  assert.notEqual(active.roamReleased, true);
  assert.notEqual(active.admitted, true);
  assert.equal(cancelled.assigned, false);
  assert.equal(cancelled.rabReleased, true);
  assert.equal(cancelled.roamReleased, true);
  for (const row of [active, cancelled]) {
    assert.equal(row.originalPayment, "captured");
    assert.equal(row.rabPrice, 100);
    assert.equal(row.booking, booking);
    assert.deepEqual(row.rabReceipt, {operation: rab});
  }
  assert.deepEqual(noEffect.map(row => row.originalPayment), labels);
  assert.deepEqual(noEffect.map(row => row.rabReleased), labels.map(label => label === "failed"));
});
