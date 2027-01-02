import { after, before, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld } from "./bookingOwnerRoamWorld.ts";
import { pairWorld, pause, type Pair, type PairWorld } from "./trailPairWorld.ts";
import { readFileSync } from "node:fs";
import { candidate, manifest, recovery } from "../../../../../docs/qualification/booking-recovery/candidate/bundle.mjs";

it("the two isolated migrations and both rollback files are pinned", () => {
  const path = new URL("../../../../../docs/qualification/booking-recovery/candidate/manifest.csv", import.meta.url);
  assert.equal(manifest, readFileSync(path, "utf8"));
});

describe("paired recovery, notices and payment changes on the same isolated copy", { skip: !HAVE_DB }, () => {
  let w: World, x: PairWorld;
  before(async () => {
    w = await bookingOwnerWorld("roam_notices");
    x = await pairWorld(w, await roamWorld(w));
  });
  after(async () => { await w?.close(); });

  const rollbackError = async (sql: string, reason: RegExp) => {
    try { await assert.rejects(w.script(sql), reason); } finally { await w.script("ROLLBACK"); }
  };
  const owner = () => w.root.one("SELECT jsonb_build_array(md5(prosrc),proacl::text,prosecdef,proconfig) FROM pg_proc WHERE oid='public.trail_mixed_claim(uuid,uuid)'::regprocedure");
  const close = (p: Pair, roam: string) => w.root.one("SELECT public.trail_close_unused_pair($1,$2,$3)", [p.id, p.rab, roam]);
  const expired = async (p: Pair) => {
    await x.seed("UPDATE public.trail_mixed_recoveries SET enqueued_at=clock_timestamp()-interval '15 minutes' WHERE id='" + p.id + "'");
    return w.root.one("SELECT public.trail_mixed_claim($1,$2)", [p.principal, randomUUID()]);
  };

  it("requires a pause, installs and reverses the clean chain, then admits all six payment layers", async () => {
    const prior = await owner();
    await pause(w, false);
    await rollbackError(recovery.forward, /pause Roam/);
    await pause(w);
    await w.script(recovery.forward);
    assert.notDeepEqual(await owner(), prior);
    await rollbackError(recovery.forward, /unexpected paired owner/);
    await w.script(recovery.reverse);
    assert.deepEqual(await owner(), prior);
    assert.equal(await w.root.one("SELECT to_regclass('public.trail_closed_pairs') IS NULL"), true);
    await w.script(recovery.forward);
    const checkout = candidate[1]!;
    await w.script(checkout.forward);
    await rollbackError(recovery.reverse, /reverse checkout first/);
    await w.script(checkout.reverse);
    await w.script(checkout.forward);
    await pause(w, false);
    for (const role of ["anon", "authenticated", "service_role"]) {
      assert.equal(await w.root.one("SELECT has_function_privilege($1,'public.trail_close_unused_pair(uuid,uuid,uuid)','EXECUTE') OR has_table_privilege($1,'public.trail_closed_pairs','SELECT') OR has_function_privilege($1,'public.trail_pair_sent(public.trail_mixed_recoveries)','EXECUTE')", [role]), false);
    }
  });

  // Each rule below is asked on its own: everything else about the copy, pair or registration is in order.
  it("one record of any kind refuses the recovery rollback, and without it only the checkout layer does", async () => {
    const pair = (columns: string, values: string) => "INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam," + columns +
      ") VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()," + values + ")";
    const notice = (topic: string) => ["a " + topic + " notice", "roam_activity_deliveries", "INSERT INTO public.roam_activity_deliveries(recipient,outing,topic,source,source_kind,revision,sent) VALUES (gen_random_uuid(),gen_random_uuid(),'" + topic + "',gen_random_uuid(),'request',1,now())"] as const;
    await pause(w);
    try {
      for (const [what, table, sql, reason = /paired evidence remains/] of [
        ["a pending pair", "trail_mixed_recoveries", pair("status", "'pending'")],
        ["a stop on a completed pair", "trail_mixed_recoveries", pair("status,stopped_for", "'completed','revoked'")],
        ["a worker's lease", "trail_mixed_recoveries", pair("status,lease,due", "'pending',gen_random_uuid(),clock_timestamp()+interval '30 seconds'"), /drain workers/],
        ["a closed pair", "trail_closed_pairs", "INSERT INTO public.trail_closed_pairs(id,rab,roam,version,generation,stop,booking,link,reason) VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'expired')"],
        ["an approval cycle", "roam_approval_cycles", "INSERT INTO public.roam_approval_cycles VALUES (gen_random_uuid(),gen_random_uuid(),'{}',now())"],
        ["one approval that was shown", "roam_approvals_shown", "INSERT INTO public.roam_approvals_shown VALUES (gen_random_uuid(),gen_random_uuid(),NULL)"],
        ...["hosts_changed", "request_expired", "request_revoked", "request_unfinished", "request_review", "group_request_stopped"].map(notice),
      ] as Array<readonly [string, string, string, RegExp?]>) {
        await x.seed(sql);
        try { await rollbackError(recovery.reverse, reason); } catch (e) { throw new Error(what, { cause: e }); }
        await x.seed("DELETE FROM public." + table);
      }
      await rollbackError(recovery.reverse, /reverse checkout first/);
    } finally { await pause(w, false); }
  });

  it("retains a confirmed Buddy and refuses closure or rollback while reconciliation is outstanding", async () => {
    const { pairs: [p] } = await x.trail();
    const first = await x.enqueue(p!);
    assert.equal(first.registered, true);
    assert.deepEqual(await expired(p!), { waiting: true });
    assert.equal(await close(p!, first.operation), false);
    assert.equal(await w.root.one("SELECT stopped_for FROM public.trail_mixed_recoveries WHERE id=$1", [p!.id]), "reconciliation");
    assert.equal(await w.root.one("SELECT receipt IS NOT NULL FROM public.rab_owner_operations WHERE id=$1", [p!.rab]), true);
    await pause(w);
    try { await rollbackError(recovery.reverse, /paired evidence remains/); } finally { await pause(w, false); }
  });

  const unused = async () => {
    const { pairs: [p] } = await x.trail();
    assert.ok(p);
    await x.seed("UPDATE public.rent_buddy_bookings SET status='requested' WHERE id='" + p.booking + "';" +
      "UPDATE public.rab_owner_operations SET state='held',receipt=NULL WHERE id='" + p.rab + "';" +
      "DELETE FROM public.trail_party_funding WHERE version='" + p.version + "';" +
      "INSERT INTO public.rab_source_contracts(kind,subject,principal,market,services,authority_reference) VALUES ('coordinator','" +
      p.s.booker + "','" + p.principal + "','Lisbon',ARRAY['walk'],'test')");
    return p;
  };

  /** The thirty seconds of the last lease pass, and the pair was enqueued `minutes` ago. */
  const later = (p: Pair, minutes = 0) => x.seed("UPDATE public.trail_mixed_recoveries SET due=clock_timestamp()-interval '1 second'" +
    (minutes ? ",enqueued_at=clock_timestamp()-interval '" + minutes + " minutes'" : "") + " WHERE id='" + p.id + "'");
  const claim = (p: Pair) => w.root.one("SELECT public.trail_mixed_claim($1,$2)", [p.principal, randomUUID()]);
  const stopped = (p: Pair) => w.root.one("SELECT stopped_for FROM public.trail_mixed_recoveries WHERE id=$1", [p.id]);

  /** One worker pass: claimed with both sides unused, the Buddy confirmed, the Roam request sent. The worker's reply is lost. */
  const sent = async () => {
    const p = await unused(), key = randomUUID();
    assert.equal((await x.enqueue(p)).registered, true);
    const job = await w.root.one("SELECT public.trail_mixed_claim($1,$2)", [p.principal, key]);
    assert.equal(job.id, p.id);
    await x.seed("UPDATE public.rent_buddy_bookings SET status='scheduled' WHERE id='" + p.booking + "';" +
      "UPDATE public.rab_owner_operations SET state='confirmed',receipt=jsonb_build_object('operation',id) WHERE id='" + p.rab + "';" +
      // The worker reserves the payer's share before each effect.
      "INSERT INTO public.trail_party_funding(trip,request,version,generation,payer,currency,planned,uncovered,valid_until) VALUES ('" +
      [p.s.trip, p.request, p.version].join("','") + "',1,'" + p.s.booker + "','USD',100,0,extract(epoch FROM clock_timestamp())::bigint+1200)");
    job.native.rabReceipt = { operation: p.rab };
    const { operation, review } = await x.operation(p);
    for (const [op, state] of [["reserve", "reserved"], ["execute", "submitted"]] as const) {
      assert.equal(await x.permit(p, { key, job }), true);
      assert.equal((await x.act(p, op, { operation, review, claim: key })).state, state);
    }
    assert.equal(await x.party(p), "pending");
    assert.equal(await w.root.one("SELECT state='queued' AND receipt IS NULL FROM public.roam_core_jobs WHERE operation=$1", [operation]), true);
    return p;
  };

  it("a request that was sent waits for the host, also after fifteen minutes, and the pair completes", async () => {
    const p = await sent();
    await later(p);
    assert.equal((await claim(p)).id, p.id, "a lost reply is read again inside the deadline");
    for (const minutes of [16, 40]) {
      await later(p, minutes);
      assert.equal((await claim(p)).id, p.id, "at minute " + minutes);
      assert.deepEqual(await claim(p), {}, "the lease still lasts, so this pair does not keep other pairs waiting");
      assert.equal(await stopped(p), null);
    }
    assert.equal((await x.approve(p)).outcome, "approved");
    await later(p);
    assert.deepEqual(await claim(p), { completed: true });
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_activity_deliveries WHERE outing=$1 AND topic IN ('request_review','group_request_stopped')", [p.outing]), 0);
  });

  it("a coordinator whose permission lapses and is renewed leaves a sent request with its host; a removed one ends the wait", async () => {
    const p = await sent(), q = await sent();
    const permission = (trip: string, until: string) => "UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()" + until + " WHERE trip='" + trip + "'";
    await x.seed(permission(p.s.trip, "-interval '1 minute'"));
    await later(p);
    assert.equal((await claim(p)).id, p.id);
    await w.root.all(permission(p.s.trip, "+interval '1 hour'"));
    assert.equal(await stopped(p), null);
    assert.equal((await x.approve(p)).outcome, "approved");
    await later(p);
    assert.deepEqual(await claim(p), { completed: true });
    await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [q.s.trip]);
    assert.equal(await stopped(q), "reconciliation");
    assert.deepEqual(await x.approve(q), { error: "party_review_required" });
  });

  it("a sent request nobody answered goes to reconciliation when the outing's own time to decide has passed", async () => {
    const p = await sent();
    await later(p, 16);
    await x.seed("UPDATE public.roam_parties SET deadline=clock_timestamp()-interval '1 second' WHERE request_id='" + p.link + "'");
    assert.deepEqual(await claim(p), { waiting: true });
    assert.equal(await stopped(p), "reconciliation");
    // One the host did approve, but whose plan is under review again, waits its thirty seconds like any other.
    const q = await sent();
    assert.equal((await x.approve(q)).outcome, "approved");
    await later(q, 16);
    await x.seed("UPDATE public.roam_parties SET deadline=clock_timestamp()-interval '1 second' WHERE request_id='" + q.link + "'");
    await w.root.all("UPDATE public.test_trail_review SET approved=false WHERE for_version=$1", [q.version]);
    assert.deepEqual([await claim(q), await claim(q)], [{ waiting: true }, {}]);
    assert.equal(await stopped(q), null);
    assert.deepEqual(await w.root.one("SELECT jsonb_build_array(a.state,a.receipt IS NOT NULL,l.receipt IS NOT NULL) FROM public.rab_owner_operations a, public.roam_trip_links l WHERE a.id=$1 AND l.id=$2", [p.rab, p.link]), ["confirmed", true, true]);
    assert.equal((await x.approve(p)).outcome, "approval_closed");
  });

  it("a shorter Buddy attestation ends both operations before the fifteen-minute window", async () => {
    const p = await unused();
    const first = await x.enqueue(p);
    assert.equal(first.registered, true);
    await x.seed("UPDATE public.rab_owner_operations SET valid_until=clock_timestamp()-interval '1 second' WHERE id='" + p.rab + "'");
    assert.deepEqual(await w.root.one("SELECT public.trail_mixed_claim($1,$2)", [p.principal, randomUUID()]), { waiting: true });
    assert.equal(await w.root.one("SELECT stopped_for FROM public.trail_mixed_recoveries WHERE id=$1", [p.id]), "expired");
    assert.equal(await close(p, first.operation), true);
  });

  /** In a transaction that is taken back: one fact changed without its owner, then what is answered. */
  const given = async <T>(fact: string, ask: () => Promise<T>, before?: () => Promise<unknown>): Promise<T> => {
    await w.root.all("BEGIN");
    try {
      await before?.();
      if (fact) await w.script("SET LOCAL session_replication_role=replica;" + fact + ";SET LOCAL session_replication_role=origin");
      return await ask();
    } finally { await w.root.all("ROLLBACK"); }
  };
  const paid = (booking: string) => "INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor," +
    "commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market) VALUES (gen_random_uuid(),'" + booking + "',1,'test','" + randomUUID() + "','r',gen_random_uuid(),'platform','failed','USD',100,100,0,0,0,0,0,0,0,'t','t','US','PT')";

  it("one receipt, payment, later pair, open share, other hold or unproved fact keeps a stopped pair in place", async () => {
    const p = await unused(), { operation } = await x.enqueue(p);
    assert.deepEqual(await expired(p), { waiting: true });
    const pair = (set: string) => "UPDATE public.trail_mixed_recoveries SET " + set + " WHERE id='" + p.id + "'";
    const buddy = (set: string) => "UPDATE public.rab_owner_operations SET " + set + " WHERE id='" + p.rab + "'";
    const booking = (set: string) => "UPDATE public.rent_buddy_bookings SET " + set + " WHERE id='" + p.booking + "'";
    const job = (set: string) => "UPDATE public.roam_core_jobs SET " + set + " WHERE operation='" + operation + "'";
    const link = (set: string) => "UPDATE public.roam_trip_links SET " + set + " WHERE id='" + p.link + "'";
    const other = (state: string) => "INSERT INTO public.rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,reservation,approval,valid_until,state) SELECT gen_random_uuid(),issuer,payer,booking_id,'other',review,quote,generation,buddy,amount_minor,'other','other',valid_until,'" + state + "' FROM public.rab_owner_operations WHERE id='" + p.rab + "'";
    const roam = (state: string, receipt: string) => "INSERT INTO public.roam_coord_operations(principal,operation,link,review,state,receipt) VALUES ('" + p.principal + "',gen_random_uuid(),'" + p.link + "','other','" + state + "'," + receipt + ")";
    for (const [what, fact] of [
      ["the pair was not stopped", pair("stopped_for=NULL")],
      ["the pair is not in review", pair("status='pending'")],
      ["a worker holds the pair", pair("lease=gen_random_uuid()")],
      ["a dispatch was permitted", pair("roam_dispatch_digest=decode('12','hex')")],
      ["a dispatch was claimed", pair("roam_dispatch_claim=gen_random_uuid()")],
      ["the Buddy operation is held", buddy("state='held'")],
      ["the Buddy operation has a receipt", buddy("receipt='{}'")],
      ["another payer", buddy("payer=gen_random_uuid()")],
      ["another issuer", buddy("issuer=gen_random_uuid()")],
      ["the booking is of another trip", booking("trip_id=gen_random_uuid()")],
      ["the booking is of another traveler", booking("traveler_id=gen_random_uuid()")],
      ["the booking is scheduled", booking("status='scheduled'")],
      ["the booking is paid", booking("payment_status='captured'")],
      ["the Roam job is queued", job("state='queued'")],
      ["the Roam job is leased", job("lease=gen_random_uuid()")],
      ["the Roam job has a receipt", job("receipt='{}'")],
      ["the Roam job is of another coordinator", job("principal=gen_random_uuid()")],
      ["the review is of another booker", link("booker='" + p.s.guest + "'")],
      ["the review has a receipt", link("receipt='{}'")],
      ["the review was retired", link("retired_by_request=gen_random_uuid()")],
      ["the stop is of another trip", "UPDATE public.trip_plan_items SET trip_id=gen_random_uuid() WHERE id='" + p.item + "'"],
      ["a later pair replaces this one", "INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,previous) VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'" + p.id + "')"],
      ["the outing has the party", "INSERT INTO public.roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline) VALUES ('" + p.outing + "','" + p.s.booker + "','" + p.link + "',2,'withdrawn',1,now())"],
      ["the review is delegated", "INSERT INTO public.roam_delegations(link,principal,review,generation) VALUES ('" + p.link + "','" + p.principal + "','other',gen_random_uuid())"],
      ["another Roam operation is reserved", roam("reserved", "NULL")],
      ["another Roam operation has a receipt", roam("fenced", "'{}'")],
      ["another Buddy hold", other("held")],
      ["another Buddy operation at work", other("executing")],
      ["another confirmed Buddy", other("confirmed")],
      ["a payment, even a failed one", paid(p.booking)],
      ["a fare", "INSERT INTO public.trail_fare_instructions(request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until) VALUES ('" + [p.request, p.s.trip, p.version].join("','") + "',gen_random_uuid(),0,gen_random_uuid(),'i','b','r','{}',0)"],
      ["an open share", "INSERT INTO public.trail_party_funding(trip,request,version,generation,payer,currency,planned,uncovered,valid_until) VALUES ('" + [p.s.trip, p.request, p.version].join("','") + "',1,'" + p.s.booker + "','USD',100,0,0)"],
    ] as const) assert.equal(await given(fact, () => close(p, operation)), false, what);
    assert.equal(await w.root.one("SELECT public.trail_close_unused_pair($1,$2,$3)", [p.id, randomUUID(), operation]), false);
    assert.equal(await close(p, operation), true, "with none of them it closes");
  });

  it("a worker cannot reclaim a pair while revocation holds its lock, even after permission returns", async () => {
    const p = await unused();
    const first = await x.enqueue(p);
    assert.equal(first.registered, true);
    const writer = await w.session("owner"), worker = await w.session();
    const change = "UPDATE public.rab_source_contracts SET enabled=$1 WHERE subject=$2 AND kind='coordinator'";
    const claim = "SELECT public.trail_mixed_claim($1,$2)";
    try {
      await writer.all("BEGIN");
      await writer.all(change, [false, p.s.booker]);
      assert.deepEqual(await worker.one(claim, [p.principal, randomUUID()]), {});
      await writer.all("COMMIT");
      await writer.all(change, [true, p.s.booker]);
      assert.deepEqual(await worker.one(claim, [p.principal, randomUUID()]), {});
      assert.equal(await w.root.one("SELECT stopped_for FROM public.trail_mixed_recoveries WHERE id=$1", [p.id]), "revoked");
      assert.equal(await close(p, first.operation), true);
    } finally {
      await writer.end();
      await worker.end();
    }
  });

  it("two claimants cannot deliver two stop notices or renew an expired lease", async () => {
    const p = await unused();
    const first = await x.enqueue(p);
    assert.equal(first.registered, true);
    await x.seed("UPDATE public.trail_mixed_recoveries SET enqueued_at=clock_timestamp()-interval '15 minutes' WHERE id='" + p.id + "'");
    const a = await w.session(), b = await w.session();
    const claim = "SELECT public.trail_mixed_claim($1,$2)";
    await a.all("BEGIN");
    try {
      assert.deepEqual(await a.one(claim, [p.principal, randomUUID()]), { waiting: true });
      assert.deepEqual(await b.one(claim, [p.principal, randomUUID()]), {});
      await assert.rejects(close(p, first.operation), /could not obtain lock/);
      await a.all("COMMIT");
      assert.deepEqual(await b.one(claim, [p.principal, randomUUID()]), {});
      assert.equal(await close(p, first.operation), true);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_activity_deliveries WHERE outing=$1 AND recipient=$2 AND topic='request_expired'", [p.outing, p.s.booker]), 1);
    } finally {
      await a.end();
      await b.end();
    }
  });

  it("a concurrent transition to paid is seen before either hold can be released", async () => {
    const p = await unused();
    const first = await x.enqueue(p);
    assert.equal(first.registered, true);
    await x.seed("UPDATE public.trail_mixed_recoveries SET enqueued_at=clock_timestamp()-interval '16 minutes' WHERE id='" + p.id + "'");
    const writer = await w.session("owner"), worker = await w.session();
    try {
      await writer.all("BEGIN");
      await writer.all("UPDATE public.rent_buddy_bookings SET payment_status='captured' WHERE id=$1", [p.booking]);
      const result = worker.one("SELECT public.trail_mixed_claim($1,$2)", [p.principal, randomUUID()]);
      await w.waitingOnLock(worker.pid);
      await writer.all("COMMIT");
      assert.deepEqual(await result, { waiting: true });
      assert.equal(await close(p, first.operation), false);
      assert.deepEqual(await w.root.one("SELECT jsonb_build_array(t.stopped_for,a.state,j.state) FROM public.trail_mixed_recoveries t JOIN public.rab_owner_operations a ON a.id=t.rab JOIN public.roam_core_jobs j ON j.operation=t.roam WHERE t.id=$1", [p.id]), ["reconciliation","held","queued"]);
    } finally {
      await writer.end();
      await worker.end();
    }
  });

  it("closes only unused operations, tells the booker once and permits one fresh registration", async () => {
    // The published Trail stop and the Roam trip plan item have different IDs.
    // Keep the same reviewed place and time, as in the HTTP restart journey.
    const original = await unused();
    const p = { ...original, item: randomUUID() };
    await w.root.all("UPDATE public.test_trail_review SET reviewed=jsonb_set(reviewed,'{binding,stops,0,stop}',to_jsonb($1::uuid)) WHERE for_version=$2", [p.item, p.version]);
    const first = await x.enqueue(p);
    assert.equal(first.registered, true);
    assert.equal(await w.root.one("SELECT public.trail_pair_deadline(m)>clock_timestamp() FROM public.trail_mixed_recoveries m WHERE id=$1", [p.id]), true);
    assert.deepEqual(await expired(p), { waiting: true });
    assert.equal(await w.root.one("SELECT stopped_for FROM public.trail_mixed_recoveries WHERE id=$1", [p.id]), "expired");
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_activity_deliveries WHERE outing=$1 AND recipient=$2 AND topic='request_expired'", [p.outing, p.s.booker]), 1);
    assert.equal(await close(p, randomUUID()), false);
    assert.equal(await close(p, first.operation), true);
    assert.equal(await close(p, first.operation), true);
    assert.equal((await x.enqueue(p, randomUUID())).registered, undefined);
    const fresh = { ...p, id: randomUUID(), rab: randomUUID() };
    const payer = randomUUID(), args = [fresh.rab, randomUUID(), randomUUID(), randomUUID(), p.rab];
    await w.root.all("INSERT INTO public.rab_source_contracts(kind,subject,principal,market,services,authority_reference) VALUES ('central_payer',$1,$2,'Lisbon',ARRAY['walk'],'test payer')", [p.s.booker, payer]);
    await w.root.all("INSERT INTO public.rab_payer_reservations(operation,booking_id,issuer,coordinator,payer,effect,review,reservation,approval,amount_minor,currency,valid_until) SELECT $1,booking_id,$6,issuer,payer,$2,review,$3,$4,amount_minor,'USD',valid_until FROM public.rab_owner_operations WHERE id=$5", [...args, payer]);
    await w.root.all("INSERT INTO public.rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,reservation,approval,valid_until,state) SELECT $1,issuer,payer,booking_id,$2,review,quote,generation,buddy,amount_minor,$3,$4,valid_until,'held' FROM public.rab_owner_operations WHERE id=$5",
      args);
    // Registered again in a transaction that is taken back, with one thing not as a fresh handover has it.
    const again = async (fact: (job: string) => string) => {
      let job = "", review = "";
      return given("", () => x.register(fresh, fresh.id, job, review, {}, w.root), async () => {
        const terms = await w.root.one("SELECT public.roam_coordinate($1,$2,'proposal','{}')", [p.s.booker, p.link]);
        job = (await w.root.rpc("roam_core_enqueue", { actor: p.s.booker, link_key: p.link, terms: { checkpoint: terms.checkpoint, scope: terms.scope } })).operation;
        review = await w.root.one("SELECT review FROM public.roam_core_jobs WHERE operation=$1", [job]);
        await w.script("SET LOCAL session_replication_role=replica;" + fact(job) + ";SET LOCAL session_replication_role=origin");
      });
    };
    const closed = "(SELECT closed_at FROM public.trail_closed_pairs WHERE id='" + p.id + "')";
    const hold = (set: string) => () => "UPDATE public.rab_owner_operations SET " + set + " WHERE id='" + fresh.rab + "'";
    const old = (set: string) => () => "UPDATE public.trail_closed_pairs SET " + set + " WHERE id='" + p.id + "'";
    const contract = (set: string) => () => "UPDATE public.rab_source_contracts SET " + set + " WHERE kind='coordinator' AND subject='" + p.s.booker + "'";
    assert.equal((await again(() => "SELECT 1")).registered, true, "with none of them it registers");
    for (const [what, fact] of [
      ["the Buddy hold is older than the closure", hold("pair_created_at=" + closed)],
      ["the age of the Buddy hold is unknown", hold("pair_created_at=NULL")],
      ["the Buddy hold ran out", hold("valid_until=clock_timestamp()-interval '1 second'")],
      ["the Buddy operation has a receipt", hold("receipt='{}'")],
      ["the Roam job is older than the closure", (job) => "UPDATE public.roam_core_jobs SET enqueued_at=" + closed + " WHERE operation='" + job + "'"],
      ["the Roam job ran out", (job) => old("closed_at=closed_at-interval '1 hour'")() + ";UPDATE public.roam_core_jobs SET enqueued_at=clock_timestamp()-interval '15 minutes' WHERE operation='" + job + "'"],
      ["the closed pair was of another booking", old("booking=gen_random_uuid()")],
      ["the closed pair was of another review", old("link=gen_random_uuid()")],
      ["the closed pair followed another one", old("previous=gen_random_uuid()")],
      ["the Buddy contract is off", contract("enabled=false")],
      ["the Buddy contract is for another service", contract("services=ARRAY['drive']")],
      ["the Buddy contract is for another market", contract("market='Porto'")],
      ["the booking is paid", () => "UPDATE public.rent_buddy_bookings SET payment_status='captured' WHERE id='" + p.booking + "'"],
      ["a payment, even a failed one", () => paid(p.booking)],
      ["a member's approval is missing", () => "UPDATE public.roam_trip_links SET consented=ARRAY['" + p.s.booker + "']::uuid[] WHERE id='" + p.link + "'"],
      ["the coordinator's permission ran out", () => "UPDATE public.roam_trip_coordinators SET expires_at=clock_timestamp()-interval '1 second' WHERE trip='" + p.s.trip + "'"],
      ["the handover ran out", () => "UPDATE public.roam_delegations SET approved_until=clock_timestamp()-interval '1 second' WHERE link='" + p.link + "'"],
      ["the outing has the party", () => "INSERT INTO public.roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline) VALUES ('" + p.outing + "','" + p.s.booker + "','" + p.link + "',2,'withdrawn',1,now())"],
      ["another Roam operation is reserved", () => "INSERT INTO public.roam_coord_operations(principal,operation,link,review,state) VALUES ('" + p.principal + "',gen_random_uuid(),'" + p.link + "','other','reserved')"],
    ] as Array<[string, (job: string) => string]>) assert.equal((await again(fact)).registered, undefined, what);
    const next = await x.enqueue(fresh);
    assert.equal(next.registered, true, JSON.stringify(next));
    assert.notEqual(next.operation, first.operation);
    assert.deepEqual(await x.enqueue(fresh), next);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.trail_mixed_recoveries WHERE version=$1", [p.version]), 1);
    assert.equal(await w.root.one("SELECT state FROM public.rab_owner_operations WHERE id=$1", [p.rab]), "no_effect");
  });
});

describe("installing the paired expiry over pairs that are under way", { skip: !HAVE_DB }, () => {
  let w: World, x: PairWorld;
  before(async () => {
    w = await bookingOwnerWorld("roam_notices");
    x = await pairWorld(w, await roamWorld(w));
  });
  after(async () => { await w?.close(); });

  it("a pair both owners finished completes, a sent one waits for its host, and a half-finished one is reconciled", async () => {
    const pair = async () => {
      const [p] = (await x.trail()).pairs;
      assert.equal((await x.enqueue(p!)).registered, true);
      return p!;
    };
    const finished = await pair(), waiting = await pair(), half = await pair();
    await x.submit(finished);
    await x.submit(waiting);
    await x.claim(half);
    assert.equal((await x.approve(finished)).outcome, "approved");
    await pause(w);
    // A worker may still hold any of the three.
    try { await assert.rejects(w.script(recovery.forward), /drain workers/); } finally { await w.script("ROLLBACK"); }
    const lapse = () => x.seed("UPDATE public.trail_mixed_recoveries SET due=clock_timestamp()-interval '1 second' WHERE status<>'completed' AND due<>'infinity'");
    await lapse();
    await w.script(recovery.forward);
    await pause(w, false);
    const state = (p: Pair) => w.root.one("SELECT jsonb_build_array(stopped_for,enqueued_at) FROM public.trail_mixed_recoveries WHERE id=$1", [p.id]);
    const claim = (p: Pair) => w.root.one("SELECT public.trail_mixed_claim($1,$2)", [p.principal, randomUUID()]);
    // None gets an invented age.
    assert.deepEqual([await state(finished), await state(waiting), await state(half)], [[null, null], [null, null], ["reconciliation", null]]);
    // Nothing of it is left to withdraw, so a coordinator who goes now does not stop it either.
    await w.root.all("DELETE FROM public.roam_trip_coordinators WHERE trip=$1", [finished.s.trip]);
    assert.deepEqual(await claim(finished), { completed: true });
    assert.equal((await claim(waiting)).id, waiting.id);
    assert.equal((await x.approve(waiting)).outcome, "approved");
    await lapse();
    assert.deepEqual(await claim(waiting), { completed: true });
    assert.deepEqual(await claim(half), {});
  });
});
