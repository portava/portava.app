/** A sent request needs its dispatch digest until the host answers.
 * Simulate the earlier reversals in the same disposable transaction.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld } from "./bookingOwnerRoamWorld.ts";
import { pairWorld, pause, type Pair, type PairWorld } from "./trailPairWorld.ts";
import { bare, fixture, migration, rollback, rollbackAbove, withoutAdded } from "./proposalFixtures.ts";

const SCRIPT = rollback(4333);
// Negative control from the version before dependency and waiting-request checks.
const ORIGINAL = withoutAdded(fixture("trailDispatchRollbackProposal"));
const DEPENDENCIES = `DROP FUNCTION public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb);
  DROP FUNCTION public.trail_host_admission_current(public.roam_parties);`;
const NO_CLAIM = `DO $s$
  DECLARE f text:=pg_get_functiondef('public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure);
    asks text:='public.trail_dispatch_current(actor,l.id,key,(args->>''claim'')::uuid,op)';
  BEGIN IF position(asks IN f)=0 THEN RAISE EXCEPTION 'the coordinator does not ask for a claim'; END IF; EXECUTE replace(f,asks,'true'); END $s$;`;
const NO_TRIGGER = `DROP TRIGGER trail_save_dispatch_claim ON public.trail_mixed_recoveries; ${NO_CLAIM}`;
const REVERSED = DEPENDENCIES + NO_TRIGGER;
const COLUMN = "SELECT EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.trail_mixed_recoveries'::regclass AND attname='roam_dispatch_digest' AND NOT attisdropped)";
const WAITS = /still waits for its host/;

it("checks waiting requests before changing the dispatch owner", () => {
  const guard = SCRIPT.indexOf(" THEN RAISE EXCEPTION 'A paired request still waits");
  assert.ok(guard > 0 && guard < SCRIPT.indexOf("EXECUTE body;"));
});

describe("the 4333 rollback keeps the digest of a waiting paired request", { skip: !HAVE_DB }, () => {
  let w: World, x: PairWorld;
  before(async () => {
    w = await bookingOwnerWorld("dispatch_rollback"); x = await pairWorld(w, await roamWorld(w));
    await pause(w);
    for (const sql of rollbackAbove(4333)) await w.root.all(sql);
    await pause(w, false);
  });
  afterEach(async () => { await pause(w, false); await w?.sweep(); });
  after(async () => { await w?.close(); });

  async function sent() {
    const { pairs: [p] } = await x.trail();
    assert.equal((await x.enqueue(p!)).registered, true);
    await x.submit(p!);
    return p!;
  }
  /** Run inside a transaction and undo all of it. */
  async function undone<T>(run: () => Promise<T>) {
    await w.root.all("BEGIN");
    try { return await run(); } finally { await w.root.all("ROLLBACK"); }
  }
  const approve = async (p: Pair) => w.root.rpc("roam_admission_command", { p_outing: p.outing, p_actor: await w.root.one("SELECT host_id FROM public.roam_occurrences WHERE id=$1", [p.outing]),
    p_key: p.rab, p_command: { action: "approve", checkpoint: 1, bookerId: p.s.booker, requestId: p.link, party: 2 } });
  const goesThrough = (text: string) => undone(async () => { await w.script(REVERSED); await w.script(bare(text)); return w.root.one<boolean>(COLUMN); });

  it("CONTROL: the previous rollback drops the digest, and after 4333 is applied again the host cannot approve", async () => {
    const p = await sent();
    await pause(w);
    const trigger = await w.root.one<string>("SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='trail_save_dispatch_claim'");
    const answers = await undone(async () => {
      await w.script(NO_TRIGGER);
      await w.script(bare(ORIGINAL));
      assert.equal(await w.root.one(COLUMN), false);
      await w.script(bare(migration(4333)));
      await w.script(trigger);
      await pause(w, false);
      return approve(p);
    });
    assert.deepEqual(answers, { error: "party_review_required" });
    // The same steps without the rollback: the request itself was approvable.
    assert.equal((await undone(async () => { await pause(w, false); return approve(p); })).outcome, "approved");
    assert.equal((await x.withdraw(p)).outcome, "withdrawn");
  });

  it("refuses while a request waits, changes nothing, and the host can still approve", async () => {
    const p = await sent(), before = await x.row(p);
    await pause(w);
    await assert.rejects(goesThrough(SCRIPT), WAITS);
    assert.equal(await w.root.one(COLUMN), true);
    assert.deepEqual(await x.row(p), before);
    assert.ok(before[0]!.roam_dispatch_digest);
    await pause(w, false);
    assert.equal((await x.approve(p)).outcome, "approved");
  });

  it("does not run over a request that is being sent", async () => {
    const { pairs: [p] } = await x.trail();
    assert.equal((await x.enqueue(p!)).registered, true);
    await x.reserve(p!);
    await pause(w);
    // The worker's last call holds this row until it commits.
    const sending = await w.hold("SELECT 1 FROM public.trail_mixed_recoveries WHERE version=$1 FOR UPDATE", [p!.version]);
    try { await assert.rejects(undone(async () => { await w.script(DEPENDENCIES + NO_CLAIM); await w.script(bare(SCRIPT)); }), /lock timeout/); }
    finally { await sending.release(); }
    assert.equal(await goesThrough(SCRIPT), false, "a reserved operation gets a new permit later and does not stop the rollback");
  });

  it("goes through, with the reviewed result, once the request was answered, withdrawn or ran out", async () => {
    const state = () => w.root.one(`SELECT jsonb_build_array((SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trail_mixed_effect_permit(uuid,uuid,uuid,jsonb,uuid,jsonb)'::regprocedure),
      to_regprocedure('public.trail_dispatch_current(uuid,uuid,uuid,uuid,text)') IS NULL,(${COLUMN}))`);
    const result = (text: string) => undone(async () => { await w.script(REVERSED); await w.script(bare(text)); return state(); });
    const approved = await sent(), withdrawn = await sent(), late = await sent();
    assert.equal((await x.approve(approved)).outcome, "approved");
    assert.equal((await x.withdraw(withdrawn)).outcome, "withdrawn");
    await pause(w);
    await assert.rejects(result(SCRIPT), WAITS, "the third still waits");
    await x.seed(`UPDATE public.roam_parties SET deadline=clock_timestamp()-interval '1 second' WHERE request_id='${late.link}'`);
    assert.deepEqual(await result(SCRIPT), await result(ORIGINAL));
    for (const waiting of ["waitlisted", "held"]) {
      await x.seed(`UPDATE public.roam_parties SET state='${waiting}',deadline=clock_timestamp()+interval '1 hour' WHERE request_id='${late.link}'`);
      await assert.rejects(result(SCRIPT), WAITS, waiting);
    }
    await x.seed(`UPDATE public.roam_parties SET state='closed' WHERE request_id='${late.link}'`);
  });

  it("keeps the reviewed refusals: Roam is running, or 4334 is still installed", async () => {
    await assert.rejects(undone(() => w.script(DEPENDENCIES + bare(SCRIPT))), /Pause the Roam owner before rollback/);
    await pause(w);
    await assert.rejects(undone(() => w.script(DEPENDENCIES + bare(SCRIPT))), /Roll back 4334 before 4333/);
  });

  it("the installed reader withholds a paid departure while the original Roam publication is missing", async () => {
    const { pairs: [p] } = await x.trail();
    assert.ok(p);
    await w.root.all(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'owner','accepted')
      ON CONFLICT(trip_id,user_id) DO UPDATE SET role='owner',status='accepted'`, [p.s.trip,p.s.booker]);
    assert.equal((await x.enqueue(p)).registered, true);
    await x.submit(p);
    assert.equal((await x.approve(p)).outcome, "approved");
    // The synthetic payment is external to the dispatch fixture. Use the
    // actual booked amount, and keep that payment across the missing read.
    await x.seed(`INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,recipient_ref,
      recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,
      platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,
      amount_captured_minor,amount_refunded_minor,provider_cancel_owed)
      SELECT gen_random_uuid(),id,1,'fake','key-'||id,'pi-'||id,'acct-fixture',gen_random_uuid(),'destination','succeeded',
        'USD',reviewed_total_minor,reviewed_total_minor,0,0,0,0,0,0,0,'fixture','fixture','US','VN',reviewed_total_minor,0,false
      FROM public.rent_buddy_bookings WHERE id='${p.booking}'`);
    const observe = async () => {
      await w.root.all("SET LOCAL ROLE service_role");
      const scope = { actor:p.s.booker, target:p.s.trip, request_id:p.request };
      const status = await w.root.rpc("trail_mixed_status", scope);
      const facts = await w.root.rpc("trail_departure_facts", { ...scope, version_id:p.version });
      await w.root.all("RESET ROLE");
      assert.equal(status.items.length, 1);
      const [entry] = status.items;
      return [entry.id,entry.state,entry.rab_confirmed,entry.roam_admitted,facts.booked,facts.funded];
    };
    const complete = [p.id,"completed",true,true,true,true];
    const rows = await x.row(p);
    await undone(async () => {
      assert.deepEqual(await observe(), complete);
      const lost = await w.root.all(`DELETE FROM public.roam_admission_receipts
        WHERE outing_id=$1 AND actor_id=$2 AND action_key=$3 RETURNING action_key`, [p.outing,p.s.booker,p.link]);
      assert.equal(lost.length, 1);
      assert.deepEqual(await observe(), [p.id,"partial",true,false,false,true]);
      assert.equal(await x.party(p), "approved");
      assert.deepEqual(await x.row(p), rows);
    });
    await undone(async () => { assert.deepEqual(await observe(), complete); });
    assert.deepEqual(await x.row(p), rows);
  });

  // Run last, with the installed 4333/4334 owners. A submitted request
  // remains outstanding in this disposable clone after the rollback control.
  for (const finish of ["ROLLBACK", "COMMIT"] as const) {
    it(`paired execute rechecks the worker lease after a lock wait (expiry transaction: ${finish})`, async () => {
      const { pairs: [p] } = await x.trail();
      assert.ok(p);
      assert.equal((await x.enqueue(p)).registered, true);
      const c = await x.reserve(p);
      assert.equal(await x.permit(p, c), true);
      const worker = await w.session("service_role");
      const args = { operation: c.operation, review: c.review, claim: c.key };
      await w.root.all("BEGIN");
      try {
        const rows = await w.root.all(`UPDATE public.trail_mixed_recoveries SET due=clock_timestamp()-interval '1 second'
          WHERE id=$1 AND lease=$2 RETURNING id`, [c.job.id, c.key]);
        assert.equal(rows.length, 1);
        const pending = worker.rpc("roam_coordinate", { actor: p.principal, link_key: p.link, op: "execute", args });
        pending.catch(() => {});
        await w.waitingOnLock(worker.pid);
        assert.equal(await x.party(p), undefined);
        await w.root.all(finish);
        const result = await pending;
        if (finish === "ROLLBACK") {
          assert.equal(result.state, "submitted");
          assert.equal(await x.party(p), "pending");
        } else {
          assert.deepEqual(result, { error: "review_selection_again" });
          assert.equal(await x.party(p), undefined);
          const next = await x.claim(p);
          assert.notEqual(next.key, c.key);
          assert.equal(await x.permit(p, c), false);
          assert.equal(await x.permit(p, next), true);
          assert.deepEqual(await x.act(p, "execute", args), { error: "review_selection_again" });
          assert.equal(await x.party(p), undefined);
          assert.equal((await x.act(p, "execute", { ...args, claim: next.key })).state, "submitted");
          assert.equal(await x.party(p), "pending");
        }
      } catch (error) { await w.root.all("ROLLBACK"); throw error; }
    });
  }
});
