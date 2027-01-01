/**
 * 4460: a Buddy payment that is lost in a bank dispute no longer stops the departure of a Trail (owner, 27 Dec 2026).
 *
 * One reviewed Trail with a paired Buddy and Roam stop, both confirmed, in a throwaway clone. Only the payment row changes
 * between the cases, and the 4344 rules decide which rows can exist. The suite takes 4460 off first, so the control sees the
 * text of 4305, and works on a database with or without it. The offline case proves the pins and the restored text.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { planPostconditionAmendments } from "../../scripts/lib/migrationSqlBlocks.js";
import { POSTCONDITION_AMENDMENTS } from "../../scripts/lib/postconditionAmendments.js";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld } from "./bookingOwnerRoamWorld.ts";
import { pairWorld, type Pair, type PairWorld } from "./trailPairWorld.ts";
import { bare, bodyOf, fixture, md5, migration, rollback } from "./proposalFixtures.ts";

// Under review. Keep these exact files out of the approved migration and rollback lists.
const OPEN_DISPUTE = fixture("4503_trail_open_buddy_dispute");
const UNDO_OPEN_DISPUTE = fixture("2026-12-30-4503-trail-open-buddy-dispute-rollback");
const LAYER = migration(4460), UNDO = rollback(4460), FILE = "4460_trail_departure_after_lost_dispute.sql";
const quoted = (sql: string, tag: "old" | "new") => { const m = [...sql.matchAll(new RegExp(`\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$`, "g"))]; assert.equal(m.length, 1, tag); return m[0]![1]!; };

it("every pin is the md5 of the text it stands for, and the rollback puts the 4305 text back", () => {
  const was = bodyOf(migration(4305), "trail_departure_facts"), old = quoted(LAYER, "old"), now = quoted(LAYER, "new");
  assert.equal(was.split(old).length, 2);
  const becomes = was.replace(old, () => now), pins = (sql: string) => new Set([...sql.matchAll(/'([0-9a-f]{32})'/g)].map((m) => m[1]));
  for (const sql of [LAYER, UNDO]) assert.deepEqual(pins(sql), new Set([md5(was), md5(becomes)]));
  assert.deepEqual([quoted(UNDO, "old"), quoted(UNDO, "new")], [old, now]);
});

describe("4460: a Buddy payment lost in a bank dispute and the departure", { skip: !HAVE_DB }, () => {
  let w: World, x: PairWorld, p: Pair;
  const FUNCTION = `SELECT jsonb_build_object('text',md5(f.prosrc),'acl',f.proacl::text,'config',f.proconfig::text,'definer',f.prosecdef,'owner',f.proowner::regrole::text,'volatile',f.provolatile::text)
    FROM pg_proc f WHERE f.oid='public.trail_departure_facts(uuid,uuid,uuid,uuid)'::regprocedure`;
  const installed = () => w.root.one<Record<string, unknown>>(FUNCTION);
  /** Run inside a transaction and undo all of it. */
  async function undone<T>(run: () => Promise<T>) {
    await w.root.all("BEGIN");
    try { return await run(); } finally { await w.root.all("ROLLBACK"); }
  }
  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.script(sql), why); await w.root.all("ROLLBACK"); };
  const fact = (state: string, over: object = {}) => ({ state, amountMinor: 100, currency: "USD", updatedAt: "2026-12-20T10:00:00.000Z", ...over });
  const closed = (state: string) => ({ accepted: fact(state), reconcile: null });
  const held = (accepted: string | null, state: string) => ({ accepted: accepted && fact(accepted), reconcile: fact(state, { reason: "outcome_changed" }) });
  /** Replaces the payment, and answers what the departure and the payer's funding then read. */
  const paid = async (state: string, disputes: object, money: { captured?: number; refunded?: number; tax?: number; tip?: number; fee?: number; service?: number } = {}) => {
    const { tax = 0, tip = 0, fee = 0, service: price = 100 } = money;
    const total = price + tax + tip + fee;
    await x.seed(`DELETE FROM public.rent_buddy_booking_payments WHERE booking_id='${p.booking}';
      INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,recipient_ref,
        recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,
        platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,
        amount_captured_minor,amount_refunded_minor,provider_cancel_owed,disputes)
      SELECT gen_random_uuid(),id,1,'fake','key-'||id,'pi-'||id,'acct-fixture',gen_random_uuid(),'destination','${state}',
        'USD',${total},${price},${fee},${tip},${tax},0,0,0,0,'fixture','fixture','US','VN',${money.captured ?? total},${money.refunded ?? 0},false,'${JSON.stringify(disputes)}'::jsonb
      FROM public.rent_buddy_bookings WHERE id='${p.booking}'`);
    const service = await w.session("service_role");
    try {
      const facts = await service.rpc("trail_departure_facts", { actor: p.s.booker, target: p.s.trip, request_id: p.request, version_id: p.version });
      const funding = await service.rpc("trail_service_evidence", { actor: p.s.booker, target: p.s.trip, version_id: p.version, generation_id: 1, c: "USD" });
      return { booked: facts.booked, funded: facts.funded, settled: !("reconcile" in funding) };
    } finally { await service.end(); }
  };
  const READY = { booked: true, funded: true, settled: true }, STOPS = { booked: true, funded: false, settled: true };

  before(async () => {
    w = await bookingOwnerWorld("lost_dispute"); x = await pairWorld(w, await roamWorld(w));
    // Unwind the newer dispute rule before testing its historical predecessors.
    if (await w.root.one("SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex')='72b58db9a991deb7caca0b1070332d5bbe78ca550305b68b7332d031e99be851' FROM pg_proc WHERE oid='public.trail_departure_facts(uuid,uuid,uuid,uuid)'::regprocedure")) {
      await w.script(UNDO_OPEN_DISPUTE);
    }
    // Exercise 4460 against its own predecessor even on the newer chain.
    if (await w.root.one("SELECT position('b.service_minor::numeric+b.tax_minor' IN prosrc)>0 FROM pg_proc WHERE oid='public.trail_departure_facts(uuid,uuid,uuid,uuid)'::regprocedure")) {
      await w.script(rollback(4491));
    }
    await w.script(UNDO);
    p = (await x.trail()).pairs[0]!;
    await w.root.all(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'owner','accepted')
      ON CONFLICT(trip_id,user_id) DO UPDATE SET role='owner',status='accepted'`, [p.s.trip, p.s.booker]);
    assert.equal((await x.enqueue(p)).registered, true);
    await x.submit(p);
    assert.equal((await x.approve(p)).outcome, "approved");
  });
  after(async () => { await w?.close(); });

  it("CONTROL: with the text of 4305 the lost payment stops the departure", async () => {
    assert.deepEqual(await paid("succeeded", {}), READY);
    assert.deepEqual(await paid("reversed", { dp_1: closed("lost") }), STOPS);
  });

  it("installs, installs again without a change, comes off, and installs again", async () => {
    const before = await installed(), rows = () => w.root.one("SELECT md5(jsonb_agg(to_jsonb(b) ORDER BY id)::text) FROM public.rent_buddy_booking_payments b"), kept = await rows();
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,repeat('a',64),'ci') ON CONFLICT(filename) DO NOTHING", [FILE]);
    await w.script(LAYER);
    const now = await installed();
    assert.deepEqual({ ...now, text: null }, { ...before, text: null }, "only the text changes");
    assert.notEqual(now["text"], before["text"]);
    await w.script(LAYER);
    assert.deepEqual(await installed(), now);
    await w.script(UNDO);
    assert.deepEqual(await installed(), before);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename=$1", [FILE]), 0, "its receipt goes with it");
    await w.script(UNDO);
    assert.deepEqual(await installed(), before);
    await w.script(LAYER);
    assert.deepEqual(await installed(), now);
    assert.equal(await rows(), kept, "no payment changes");
  });

  it("a payment that was lost, in whole or in part, lets the group go", async () => {
    for (const [why, disputes] of [["lost", { dp_1: closed("lost") }], ["a part lost", { dp_1: { accepted: fact("lost", { amountMinor: 40 }), reconcile: null } }],
      ["one won and one lost", { dp_1: closed("won"), dp_2: closed("lost") }]] as const) assert.deepEqual(await paid("reversed", disputes), READY, why);
    assert.deepEqual(await paid("succeeded", { dp_1: closed("won") }), READY, "won, as before");
  });

  it("everything else that stopped it still does", async () => {
    for (const [why, state, disputes, money] of [
      ["an open dispute", "disputed", { dp_1: closed("needs_response") }], ["one under review", "disputed", { dp_1: closed("under_review") }],
      ["one lost and another one open", "reversed", { dp_1: closed("lost"), dp_2: closed("under_review") }],
      ["reversed, and nothing says why", "reversed", {}], ["reversed, and only a dispute that was won", "reversed", { dp_1: closed("won") }],
      ["lost, and a part refunded", "reversed", { dp_1: closed("lost") }, { refunded: 1 }], ["lost, and not captured in full", "reversed", { dp_1: closed("lost") }, { captured: 99 }],
      ["refunded", "refunded", {}, { refunded: 100 }],
    ] as const) assert.deepEqual(await paid(state, disputes, money), STOPS, why);
    for (const [why, disputes] of [["lost, and then reported won", { dp_1: held("lost", "won") }], ["one lost, and another one contradicted", { dp_1: closed("lost"), dp_2: held("won", "lost") }],
      ["only a report that is held", { dp_1: held(null, "lost") }]] as const) assert.deepEqual(await paid("reversed", disputes), { ...STOPS, settled: false }, why);
  });

  it("neither file replaces a text it does not know", async () => {
    const other = `DO $f$ BEGIN EXECUTE replace(pg_get_functiondef('public.trail_departure_facts(uuid,uuid,uuid,uuid)'::regprocedure),'all_booked boolean:=true','all_booked boolean:=false'); END $f$;`;
    for (const [file, why] of [[LAYER, /PRECONDITION FAILED \(4460\)/], [UNDO, /ROLLBACK REFUSED \(4460\)/]] as const)
      await undone(async () => { await w.script(other); await assert.rejects(w.script(bare(file)), why); });
    await refused(`BEGIN; ALTER TABLE public.rent_buddy_booking_payments RENAME COLUMN disputes TO disputes_before; ${bare(LAYER)}`, /4344 creates it/);
    await refused(`BEGIN; GRANT EXECUTE ON FUNCTION public.trail_departure_facts(uuid,uuid,uuid,uuid) TO authenticated; ${bare(LAYER)}`, /POSTCONDITION FAILED \(4460\)/);
  });

  it("the departure can still be read after 4344 is rolled back, which drops its functions and keeps the evidence", async () => {
    await paid("succeeded", {});
    await undone(async () => {
      await w.script(bare(rollback(4344)));
      assert.equal(await w.root.one("SELECT to_regprocedure('public.rab_dispute_lost(jsonb)') IS NULL"), true);
      const facts = await w.root.rpc("trail_departure_facts", { actor: p.s.booker, target: p.s.trip, request_id: p.request, version_id: p.version });
      assert.deepEqual([facts.booked, facts.funded], [true, true]);
    });
  });

  it("4491 requires the approved service and the entire taxed capture, then rolls back to 4460", async () => {
    const prior = await installed();
    assert.deepEqual(await paid("succeeded", {}, { tax: 8 }), STOPS);
    await w.script(migration(4491));
    assert.deepEqual(await paid("succeeded", {}, { tax: 8 }), READY);
    assert.deepEqual(await paid("reversed", { dp: closed("lost") }, { tax: 8 }), READY);
    assert.deepEqual(await paid("succeeded", {}), READY);
    for (const money of [{ captured: 100 }, { refunded: 1 }, { tip: 1 }, { fee: 1 }, { service: 92 }]) {
      assert.deepEqual(await paid("succeeded", {}, { tax: 8, ...money }), STOPS);
    }
    await w.script(rollback(4491));
    assert.deepEqual(await installed(), prior);
    assert.deepEqual(await paid("succeeded", {}, { tax: 8 }), STOPS);
  });

  it("4503 allows evidenced open disputes for departure, preserves money checks and restores 4491", async () => {
    const up = OPEN_DISPUTE, down = UNDO_OPEN_DISPUTE;
    const file = "4503_trail_open_buddy_dispute.sql", tax = "4491_rab_confirmed_tax.sql";
    const plan = (files: string[], source = up) => {
      const sql = new Map([[FILE, LAYER], [tax, migration(4491)], [file, source]]);
      const checks = planPostconditionAmendments({ files, applied: new Set(files), amendments: POSTCONDITION_AMENDMENTS,
        sqlOf: (name) => sql.get(name) ?? null });
      assert.deepEqual(checks.refused, []);
      assert.deepEqual(checks.blocks.map((b) => b.file).sort(), [...files].sort());
      return checks.blocks.map((b) => b.text).join("\n");
    };
    await w.script(LAYER);
    await undone(async () => { await assert.rejects(w.script(bare(up)), /4503: unexpected departure body/); });
    await w.script(migration(4491));
    const previousChecks = plan([FILE, tax]);
    await w.script(previousChecks);
    const prior = await installed(), open = { dp: closed("needs_response") };
    const funding = async () => (await paid("disputed", open, { tax: 8 })).funded;
    assert.equal(await funding(), false);
    const evidence = () => w.root.one("SELECT md5(jsonb_agg(to_jsonb(b) ORDER BY id)::text) FROM public.rent_buddy_booking_payments b");
    const before = await evidence();
    await w.script(up);
    const now = await installed();
    const currentChecks = plan([FILE, tax, file]);
    await w.script(currentChecks);
    for (const stale of [previousChecks, plan([FILE, file]), plan([FILE, tax, file], up + "\n-- different migration")])
      await undone(async () => { await assert.rejects(w.script(stale), /POSTCONDITION FAILED \(4460\)/); });
    assert.notEqual(now["text"], prior["text"]);
    assert.deepEqual({ ...now, text: null }, { ...prior, text: null });
    await w.script(up);
    assert.deepEqual(await installed(), now);
    assert.equal(await evidence(), before);
    await undone(async () => {
      await w.root.all("GRANT EXECUTE ON FUNCTION public.trail_departure_facts(uuid,uuid,uuid,uuid) TO authenticated");
      await assert.rejects(w.script(bare(down)), /4503: unexpected departure permissions/);
    });
    for (const [state, disputes] of [
      ["disputed", open], ["disputed", { dp: closed("under_review") }],
      ["reversed", { dp: closed("lost"), other: closed("under_review") }],
      ["reversed", { dp: closed("lost") }], ["succeeded", { dp: closed("won") }], ["succeeded", {}],
    ] as const) {
      const result = await paid(state, disputes, { tax: 8 });
      assert.equal(result.booked && result.funded, true, state);
    }
    for (const money of [{ captured: 100 }, { refunded: 1 }, { tip: 1 }, { fee: 1 }, { service: 92 }])
      assert.equal((await paid("disputed", open, { tax: 8, ...money })).funded, false);
    for (const disputes of [{}, { dp: held("needs_response", "lost") }, { dp: closed("won") }])
      assert.equal((await paid("disputed", disputes)).funded, false);
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,repeat('a',64),'ci')", [file]);
    const kept = await evidence();
    await w.script(down);
    await w.script(down);
    assert.deepEqual(await installed(), prior);
    await w.script(previousChecks);
    assert.equal(await evidence(), kept);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename=$1", [file]), 0);
    assert.equal(await funding(), false);
    await w.script(up);
    assert.deepEqual(await installed(), now);
    assert.equal(await funding(), true);
    await w.script(currentChecks);
    await w.script(down);
    await w.script(rollback(4491));
  });
});
