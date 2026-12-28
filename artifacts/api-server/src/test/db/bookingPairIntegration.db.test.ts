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
      assert.equal(await w.root.one("SELECT has_function_privilege($1,'public.trail_close_unused_pair(uuid,uuid,uuid)','EXECUTE') OR has_table_privilege($1,'public.trail_closed_pairs','SELECT')", [role]), false);
    }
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

  it("a shorter Buddy attestation ends both operations before the fifteen-minute window", async () => {
    const p = await unused();
    const first = await x.enqueue(p);
    assert.equal(first.registered, true);
    await x.seed("UPDATE public.rab_owner_operations SET valid_until=clock_timestamp()-interval '1 second' WHERE id='" + p.rab + "'");
    assert.deepEqual(await w.root.one("SELECT public.trail_mixed_claim($1,$2)", [p.principal, randomUUID()]), { waiting: true });
    assert.equal(await w.root.one("SELECT stopped_for FROM public.trail_mixed_recoveries WHERE id=$1", [p.id]), "expired");
    assert.equal(await close(p, first.operation), true);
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
    const next = await x.enqueue(fresh);
    assert.equal(next.registered, true, JSON.stringify(next));
    assert.notEqual(next.operation, first.operation);
    assert.deepEqual(await x.enqueue(fresh), next);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.trail_mixed_recoveries WHERE version=$1", [p.version]), 1);
    assert.equal(await w.root.one("SELECT state FROM public.rab_owner_operations WHERE id=$1", [p.rab]), "no_effect");
  });
});
