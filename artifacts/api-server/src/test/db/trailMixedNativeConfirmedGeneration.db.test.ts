import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { exec, HAVE_DB } from "./localDb.ts";

// The coordinator RAB owner (4218 rab_owner_action 'execute') confirms through
// rab_quote_action(op.payer,b.id,op.buddy,op.quote,op.generation,'confirm',...).
// That moves the booking to rab_generation = op.generation + 1 and returns a
// receipt carrying the new generation, but the owner-operation row keeps the
// generation it was reserved at. The rows below are exactly what the real
// reserve -> execute path wrote in the P5 release lab (probe o2: operation
// generation 0, receipt generation 1, booking generation 1, status scheduled).
// The pre-4368 reader compared the live booking only to the reserved generation.
// Exercise a real owner receipt and a later quote with a distinct offer ID.
// This seeded fixture has no Roam scope, so it asserts 'assigned' only; the
// 'currentTerms' half is shown by the lab's real-route run (worker-1 step).
function nativeFor(opGeneration: number, receiptGeneration: number | null, bookingGeneration: number,
  state: "held" | "confirmed", status: string, patch: Record<string, unknown> = {}, successor = false) {
  const id = randomUUID(), booker = randomUUID(), trip = randomUUID(), principal = randomUUID();
  const rab = randomUUID(), booking = randomUUID(), buddy = randomUUID(), roam = randomUUID();
  const outing = randomUUID(), link = randomUUID(), stop = randomUUID();
  const request = successor ? randomUUID() : booking;
  const receipt = state === "held" ? "NULL" : `jsonb_build_object('action','confirm','bookingId','${request}','offerId','${booking}',
    'buddyId','${buddy}','currency','USD','totalMinor',4,'quoteVersion',1${receiptGeneration === null ? "" : `,'generation',${receiptGeneration}`})`;
  const [row] = exec(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam)
      VALUES ('${id}','${trip}',gen_random_uuid(),gen_random_uuid(),1,'${stop}','${booker}','${principal}','${rab}','${roam}');
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,trip_id,rab_starts_at,
      rab_request_id,rab_generation,rab_quote_version,group_size,status,payment_status,reviewed_total_minor,rab_quote_retired,rab_meeting_label)
      VALUES ('${booking}','${buddy}','${booker}','2030-05-02',1,'Fixture City','walk','${trip}','2030-05-02 10:00+00',
        '${request}',${bookingGeneration},1,1,'${status}','not_required',4,false,'Museum entrance');
    INSERT INTO rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,
      reservation,approval,valid_until,state,receipt)
      VALUES ('${rab}','${principal}','${booker}','${booking}','confirm',repeat('a',64),1,${opGeneration},'${buddy}',4,
        'reservation','approval','2030-05-03 00:00+00','${state}',${receipt} || $receipt$${JSON.stringify(patch)}$receipt$::jsonb);
    INSERT INTO trip_plan_items(id,trip_id,title) VALUES ('${stop}','${trip}','Museum');
    INSERT INTO roam_occurrences(id,moment_id,host_id,cohosts,creation_terms,hold_seconds,reconfirm_seconds,meeting,
      capacity,starts_at,ends_at,request_until,decision_until,meet_until,allow_late,waitlist_enabled)
      VALUES ('${outing}',gen_random_uuid(),gen_random_uuid(),'{}','{}',60,60,'Museum entrance',3,
        '2030-05-02 10:00+00','2030-05-02 11:00+00','2030-05-02 08:00+00','2030-05-02 09:00+00','2030-05-02 10:15+00',false,true);
    INSERT INTO roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)
      VALUES ('${link}','${stop}',0,'${outing}',1,'${booker}',ARRAY['${booker}']::uuid[]);
    INSERT INTO roam_core_jobs(operation,link,principal,review) VALUES ('${roam}','${link}','${principal}',repeat('b',64));
    SET LOCAL session_replication_role = origin;
    SELECT public.trail_mixed_native(m) FROM public.trail_mixed_recoveries m WHERE id='${id}';
    ROLLBACK;`).map(line => JSON.parse(line));
  return row;
}

it("counts a coordinator operation confirmed by the RAB owner as assigned", {skip: !HAVE_DB}, () => {
  const row = nativeFor(0, 1, 1, "confirmed", "scheduled");
  assert.equal(row.rabState, "confirmed");
  assert.equal(row.assigned, true, "owner-confirmed operation (op generation 0, receipt and booking generation 1) must be assigned");
});

it("still reads a held operation at the reserved generation as unassigned", {skip: !HAVE_DB}, () => {
  const row = nativeFor(0, null, 0, "held", "requested");
  assert.equal(row.rabState, "held");
  assert.equal(row.assigned, false);
});

it("does not assign a confirmed operation whose booking has since moved past the receipt", {skip: !HAVE_DB}, () => {
  const row = nativeFor(0, 1, 2, "confirmed", "scheduled");
  assert.equal(row.assigned, false);
});

it("binds a subsequent offer to its distinct request and reserved version", {skip: !HAVE_DB}, () => {
  const row = nativeFor(9, 10, 10, "confirmed", "scheduled", {}, true);
  assert.notEqual(row.rabReceipt.offerId, row.rabReceipt.bookingId);
  assert.equal(row.assigned, true);
  assert.equal(nativeFor(9, 11, 11, "confirmed", "scheduled").assigned, false);
  assert.equal(nativeFor(9, null, 10, "confirmed", "scheduled").assigned, false);
});

it("does not promote a stale, foreign or malformed receipt to an assignment", {skip: !HAVE_DB}, () => {
  for (const patch of [
    { action: "release" }, { bookingId: randomUUID() }, { offerId: randomUUID() },
    { buddyId: randomUUID() }, { quoteVersion: 2 }, { currency: "EUR" }, { totalMinor: 5 },
    { generation: null }, { generation: "1" }, { generation: 1.5 }, { generation: 1e25 },
  ]) {
    const row = nativeFor(0, 1, 1, "confirmed", "scheduled", patch);
    assert.equal(row.assigned, false, JSON.stringify(patch));
    assert.equal(row.rabReceipt[Object.keys(patch)[0]!], Object.values(patch)[0]);
  }
});
