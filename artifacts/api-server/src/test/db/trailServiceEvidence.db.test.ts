import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { personalFareExposure } from "../../services/payments/trailFareAuthority.js";
import { currentDatabaseUrl, exec, HAVE_DB, scalar } from "./localDb.ts";

// 4354: the installed Payments reader that keeps a payer's original Buddy charge in
// Trail funding during a replacement. Every read below runs the migrated
// trail_service_evidence (and, for the selected credit, the migrated
// trail_mixed_native, trail_mixed_matches and roam_trip_scope) as service_role.
// Cross-owner prerequisites are written in one rolled-back transaction with
// foreign keys and triggers bypassed; CHECK and NOT NULL constraints still apply.
// No function is replaced. Amounts are integer minor units (100 = USD 1.00).

type Reason = "payment_detail_missing" | "payment_currency_differs" | "dispute_held";
type Evidence = { known: string; selected: string; reconcile?: { booking: string; reason: Reason }[] };
const LABELS = ["not_required", "pending", "authorized", "captured", "partial", "refunded", "failed"];
const ROW_STATES = ["creating", "awaiting_payment", "processing", "succeeded", "failed", "canceled", "refunded",
  "partially_refunded", "disputed", "reversed"];
const START = "2030-05-02 10:00+00";

interface Pay {
  state: string; amount?: number; captured?: number; refunded?: number; currency?: string;
  cancelOwed?: boolean; fee?: number;
}
interface Original {
  payer: string; status?: string; label?: string; opState?: string; price?: number;
  payments?: Pay[]; booking?: string; quote?: number; previous?: string; version?: string; generation?: number;
  request?: string; stop?: string;
}

/** One trip. `sql` accumulates; `read` interleaves reads with later writes. */
class Trip {
  readonly id = randomUUID();
  readonly principal = randomUUID();
  private readonly parts: string[] = [];
  private attempts = new Map<string, number>();

  write(sql: string): this { this.parts.push(sql); return this; }

  /** A read exactly as the Payments service makes it. */
  read(actor: string, version: string | null = null, generation: number | null = null, currency = "USD"): this {
    const v = version ? `'${version}'` : "NULL";
    const g = generation === null ? "NULL" : String(generation);
    return this.write(`SET LOCAL session_replication_role = origin; SET LOCAL ROLE service_role;
      SELECT public.trail_service_evidence('${actor}','${this.id}',${v},${g},'${currency}');
      RESET ROLE; SET LOCAL session_replication_role = replica;`);
  }

  booking(traveler: string, o: { id?: string; status?: string; label?: string; total?: number; quote?: number; buddy?: string } = {}): string {
    const id = o.id ?? randomUUID();
    this.write(`INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,trip_id,rab_starts_at,
      rab_generation,rab_quote_version,group_size,status,payment_status,reviewed_total_minor,rab_quote_retired,rab_meeting_label)
      VALUES ('${id}','${o.buddy ?? randomUUID()}','${traveler}','2030-05-02',1,'Fixture City','walk','${this.id}','${START}',
      1,${o.quote ?? 1},1,'${o.status ?? "cancelled_by_buddy"}','${o.label ?? "not_required"}',${o.total ?? 100},false,'Museum entrance');`);
    return id;
  }

  pay(booking: string, p: Pay): string {
    const n = (this.attempts.get(booking) ?? 0) + 1;
    this.attempts.set(booking, n);
    const id = randomUUID(), amount = p.amount ?? 100, fee = p.fee ?? 0;
    this.write(`INSERT INTO rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,recipient_ref,
      recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,
      platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,
      amount_captured_minor,amount_refunded_minor,provider_cancel_owed)
      VALUES ('${id}','${booking}',${n},'fake','key-${id}','pi-${id}','acct-fixture',gen_random_uuid(),'destination','${p.state}',
      '${p.currency ?? "USD"}',${amount},${amount - fee},${fee},0,0,0,0,0,0,'fixture','fixture','US','VN',
      ${p.captured ?? 0},${p.refunded ?? 0},${p.cancelOwed ?? false});`);
    return id;
  }

  /** An original booking of `payer` in a mixed recovery: booking, RAB operation, request, recovery. */
  original(o: Original): { booking: string; op: string; recovery: string; request: string; version: string; stop: string } {
    const booking = o.booking ?? this.booking(o.payer, { status: o.status, label: o.label, total: o.price, quote: o.quote });
    const op = randomUUID(), recovery = randomUUID(), request = o.request ?? randomUUID();
    const version = o.version ?? randomUUID(), stop = o.stop ?? randomUUID();
    const state = o.opState ?? "confirmed";
    this.write(`INSERT INTO rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,
      reservation,approval,valid_until,state,receipt)
      SELECT '${op}','${this.principal}','${o.payer}',b.id,'confirm-${op}',repeat('a',64),${o.quote ?? 1},1,b.buddy_id,${o.price ?? 100},
      'reservation-${op}','approval-${op}','2030-05-03 00:00+00','${state}',
      ${state === "confirmed" ? `jsonb_build_object('operation','${op}')` : "NULL"} FROM rent_buddy_bookings b WHERE b.id='${booking}';`);
    if (!o.request) this.write(`INSERT INTO trail_itinerary_requests(id,layout,context_id,plan,trip,viewer,attendees,payers,binding)
      VALUES ('${request}',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'${this.id}','${o.payer}',
      ARRAY['${o.payer}']::uuid[],ARRAY['${o.payer}']::uuid[],'{}');`);
    this.write(`INSERT INTO trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,previous)
      VALUES ('${recovery}','${this.id}','${request}','${version}',${o.generation ?? 1},'${stop}','${o.payer}','${this.principal}',
      '${op}',gen_random_uuid(),${o.previous ? `'${o.previous}'` : "NULL"});`);
    for (const p of o.payments ?? []) this.pay(booking, p);
    return { booking, op, recovery, request, version, stop };
  }

  /** The fixture statements alone, for a caller that owns the transaction. */
  script(): string {
    return this.parts.join("\n");
  }

  /** Every output line of the rolled-back transaction, in order. */
  lines(): string[] {
    return exec(`BEGIN;\nSET LOCAL session_replication_role = replica;\n${this.parts.join("\n")}\nROLLBACK;`);
  }

  run(): Evidence[] {
    return this.lines().map((line) => JSON.parse(line) as Evidence);
  }
}

const established = (known: number, selected = 0): Evidence => ({ known: String(known), selected: String(selected) });
const held = (known: number, bookings: [string, Reason][], selected = 0): Evidence => ({
  ...established(known, selected),
  reconcile: [...bookings].sort(([a], [b]) => (a < b ? -1 : 1)).map(([booking, reason]) => ({ booking, reason })),
});

describe("4354 trail_service_evidence keeps the original Buddy charge", { skip: !HAVE_DB }, () => {
  it("keeps the signature, owner, grants and attributes, and installs this body", () => {
    const f = `'${"public.trail_service_evidence(uuid,uuid,uuid,bigint,text)"}'::regprocedure`;
    assert.equal(scalar(`SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=${f}`),
      "e3e8caec4c128f0097418731ff11da614f1ba964232d90d0d1fbb298a4fba5d1");
    assert.equal(scalar(`SELECT concat_ws('|',proowner::regrole,proacl::text,prosecdef,provolatile,proconfig::text,
      pg_get_function_result(oid)) FROM pg_proc WHERE oid=${f}`),
      'postgres|{postgres=X/postgres,service_role=X/postgres}|t|s|{"search_path=pg_catalog, public"}|jsonb');
    assert.deepEqual(exec(`SELECT r,has_function_privilege(r,${f},'EXECUTE') FROM unnest(ARRAY['anon','authenticated','service_role']) r`),
      ["anon|f", "authenticated|f", "service_role|t"]);
    // The text comparisons are only meaningful against real labels.
    assert.deepEqual(exec(`SELECT unnest(enum_range(NULL::public.rent_buddy_payment_status))::text`), LABELS);
  });

  it("answers a trip without a mixed recovery, and a non-USD session, exactly as before", () => {
    const t = new Trip(), payer = randomUUID();
    t.read(payer);
    t.original({ payer, label: "captured", payments: [{ state: "succeeded", captured: 100 }] });
    t.read(payer, null, null, "EUR");
    assert.deepEqual(t.run(), [established(0), established(0)]);
  });

  it("reads every booking label without a payment row: only not_required is established", () => {
    for (const status of ["cancelled_by_buddy", "scheduled"]) {
      for (const label of LABELS) {
        const t = new Trip(), payer = randomUUID();
        const { booking } = t.original({ payer, status, label });
        t.read(payer);
        const service = status === "scheduled" ? 100 : 0; // a cancelled service releases no money and owes no service
        const expected = label === "not_required" ? established(service) : held(service, [[booking, "payment_detail_missing"]]);
        assert.deepEqual(t.run(), [expected], `${status} / ${label} / no payment row`);
      }
    }
  });

  it("counts payment rows exactly, whatever the lagging label says, and a cancellation releases nothing", () => {
    // Synthetic charge 120 = service 100 + payer fee 20. The RAB price (100) never replaces it.
    const cases: [Pay, number][] = [
      [{ state: "creating", amount: 120, fee: 20 }, 120],
      [{ state: "awaiting_payment", amount: 120, fee: 20 }, 120],
      [{ state: "processing", amount: 120, fee: 20 }, 120],
      [{ state: "succeeded", amount: 120, fee: 20, captured: 120 }, 120],
      [{ state: "partially_refunded", amount: 120, fee: 20, captured: 120, refunded: 40 }, 80],
      [{ state: "refunded", amount: 120, fee: 20, captured: 120, refunded: 120 }, 0],
      [{ state: "failed", amount: 120, fee: 20 }, 0],
      [{ state: "canceled", amount: 120, fee: 20 }, 0],
      [{ state: "canceled", amount: 120, fee: 20, cancelOwed: true }, 120], // the open intent can still be paid
      [{ state: "disputed", amount: 120, fee: 20, captured: 120 }, 120],
      [{ state: "reversed", amount: 120, fee: 20, captured: 120 }, 120], // a lost chargeback stays counted until reconciled
    ];
    assert.deepEqual([...new Set(cases.map(([p]) => p.state))].sort(), [...ROW_STATES].sort());
    for (const [p, owed] of cases) {
      for (const label of LABELS) {
        const t = new Trip(), payer = randomUUID();
        t.original({ payer, status: "cancelled_by_buddy", label, payments: [p] });
        t.read(payer);
        assert.deepEqual(t.run(), [established(owed)], `${p.state}${p.cancelOwed ? "+cancel owed" : ""} / label ${label}`);
      }
    }
  });

  it("counts an active, paid service once, and only held, executing or confirmed operations hold a service", () => {
    const t = new Trip(), payer = randomUUID();
    // The confirmed service (price 100) and its own charge (120 with fee): one charge, counted once.
    t.original({ payer, status: "scheduled", label: "captured", payments: [{ state: "succeeded", amount: 120, fee: 20, captured: 120 }] });
    t.read(payer);
    const results = t.run();
    assert.deepEqual(results, [established(120)]);
    for (const [opState, owed] of [["held", 100], ["executing", 100], ["confirmed", 100], ["no_effect", 0]] as const) {
      for (const status of ["requested", "scheduled", "confirmed", "in_progress", "cancelled", "cancelled_by_traveler", "declined", "expired"]) {
        const s = new Trip(), p = randomUUID();
        s.original({ payer: p, status, opState });
        s.read(p);
        const active = !["cancelled", "cancelled_by_traveler", "cancelled_by_buddy", "declined", "expired"].includes(status);
        assert.deepEqual(s.run(), [established(active ? owed : 0)], `${opState} / ${status}`);
      }
    }
  });

  it("counts one booking once across duplicate recovery references and attempts, and keeps a replaced original", () => {
    const t = new Trip(), payer = randomUUID();
    const first = t.original({ payer, status: "cancelled_by_buddy", label: "partial",
      payments: [{ state: "failed" }, { state: "partially_refunded", captured: 100, refunded: 40 }] });
    // A second operation and recovery for the SAME booking (a later quote), and a replacement booking.
    t.original({ payer, booking: first.booking, quote: 2, opState: "no_effect", request: first.request });
    const replacement = t.original({ payer, status: "scheduled", opState: "held", price: 150, previous: first.recovery, request: first.request });
    t.read(payer);
    // Without the original's payment rows it can no longer be established, and only it is held.
    t.write(`DELETE FROM rent_buddy_booking_payments WHERE booking_id='${first.booking}';`);
    t.read(payer);
    assert.deepEqual(t.run(), [established(60 + 150), held(150, [[first.booking, "payment_detail_missing"]])]);
    assert.ok(replacement.booking);
  });

  it("keeps each payer's evidence to their own bookings and each charge to its currency", () => {
    const t = new Trip(), a = randomUUID(), b = randomUUID();
    t.original({ payer: a, label: "captured", payments: [{ state: "succeeded", captured: 100 }] });
    const missing = t.original({ payer: a, label: "captured" });
    t.original({ payer: b, label: "captured", payments: [{ state: "succeeded", amount: 70, captured: 70 }] });
    const foreign = t.original({ payer: b, label: "captured", payments: [{ state: "succeeded", amount: 90, captured: 90, currency: "EUR" }] });
    t.read(a).read(b).read(a, null, null, "EUR").read(b, null, null, "EUR");
    assert.deepEqual(t.run(), [
      held(100, [[missing.booking, "payment_detail_missing"]]),
      held(70, [[foreign.booking, "payment_currency_differs"]]),
      established(0), established(0),
    ]);
  });

  it("holds a dispute that 4344's evidence keeps for a person, and counts an open dispute in full", () => {
    // Before 4344 this adds its column for the test only (rolled back); with 4344 installed it is a no-op
    // and its shape CHECKs apply to the evidence below. The reader names the column through to_jsonb.
    const t = new Trip(), payer = randomUUID();
    t.write(`ALTER TABLE rent_buddy_booking_payments ADD COLUMN IF NOT EXISTS disputes jsonb NOT NULL DEFAULT '{}'::jsonb;`);
    const open = t.original({ payer, label: "captured" });
    const row = t.pay(open.booking, { state: "disputed", amount: 120, fee: 20, captured: 120 });
    const facts = `jsonb_build_object('state','under_review','amountMinor',120,'currency','USD','updatedAt','2030-05-03T00:00:00Z')`;
    t.write(`UPDATE rent_buddy_booking_payments SET disputes=jsonb_build_object('dp_1',jsonb_build_object('accepted',${facts},'reconcile','null'::jsonb)) WHERE id='${row}';`);
    t.read(payer);
    t.write(`UPDATE rent_buddy_booking_payments SET disputes=jsonb_build_object('dp_1',jsonb_build_object('accepted',${facts},
      'reconcile',${facts}||jsonb_build_object('reason','outcome_changed','state','won'))) WHERE id='${row}';`);
    t.read(payer);
    assert.deepEqual(t.run(), [established(120), held(0, [[open.booking, "dispute_held"]])]);
  });

  it("follows late corrections: delayed webhooks, a confirmed refund and a reconciled record", () => {
    const t = new Trip(), payer = randomUUID();
    const o = t.original({ payer, status: "cancelled_by_buddy", label: "not_required" });
    const row = t.pay(o.booking, { state: "processing" });
    t.read(payer); // the label still says not_required: the row counts
    t.write(`UPDATE rent_buddy_booking_payments SET state='succeeded',amount_captured_minor=100 WHERE id='${row}';`).read(payer);
    t.write(`UPDATE rent_buddy_bookings SET payment_status='captured' WHERE id='${o.booking}';`).read(payer);
    t.write(`UPDATE rent_buddy_booking_payments SET state='partially_refunded',amount_refunded_minor=40 WHERE id='${row}';`).read(payer);
    // A label written out of band, no record: held until a person supplies the record.
    const legacy = t.original({ payer, label: "captured" });
    t.read(payer);
    t.pay(legacy.booking, { state: "refunded", captured: 100, refunded: 100 });
    t.read(payer);
    assert.deepEqual(t.run(), [established(100), established(100), established(100), established(60),
      held(60, [[legacy.booking, "payment_detail_missing"]]), established(60)]);
  });

  it("credits only the reviewed, current, matching original, never above what it holds", () => {
    // A complete Roam and Trips fixture, so trail_mixed_native, trail_mixed_matches and
    // roam_trip_scope run for real. A matched outing has a venue, so it is a public source.
    const scenario = (o: { label: string; pay?: Pay; alloc: number; readVersion?: "same" | "other"; readGeneration?: number; current?: boolean }) => {
      const t = new Trip(), payer = randomUUID(), host = randomUUID(), place = randomUUID(), post = randomUUID();
      const outing = randomUUID(), link = randomUUID(), stop = randomUUID(), version = randomUUID(), request = randomUUID();
      t.write(`INSERT INTO feature_flags(flag,enabled) VALUES ('roam_public_live_plans_enabled',true)
          ON CONFLICT (flag) DO UPDATE SET enabled=true;
        INSERT INTO trips(id,title,destination_city,owner_id) VALUES ('${t.id}','Fixture','Fixture City','${payer}');
        INSERT INTO trip_plan_items(id,trip_id,title,version,status,privacy_scope,plan_scope,visibility,location_is_private,
          creator_id,starts_at,ends_at,place_id) VALUES ('${stop}','${t.id}','Museum',0,'confirmed','crew','all_crew','members',false,
          '${payer}','${START}','2030-05-02 11:00+00','${place}');
        INSERT INTO places(id,name,normalized_name,city) VALUES ('${place}','Museum','museum','Fixture City');
        INSERT INTO profiles(id,handle,name) VALUES ('${host}','host_${host.slice(0, 8)}','Host');
        INSERT INTO posts(id,author_id,canonical_place_id,published_at) VALUES ('${post}','${host}','${place}','2026-01-01 00:00+00');
        INSERT INTO roam_occurrences(id,source_post,venue,activity,zone,published,host_id,cohosts,creation_terms,hold_seconds,
          reconfirm_seconds,meeting,capacity,starts_at,ends_at,request_until,decision_until,meet_until,allow_late,waitlist_enabled)
          VALUES ('${outing}','${post}','${place}','{"kind":"walk"}','Fixture zone',true,'${host}','{}','{}',60,60,'Museum entrance',3,
          '${START}','2030-05-02 11:00+00','2030-05-02 08:00+00','2030-05-02 09:00+00','2030-05-02 10:15+00',false,true);
        INSERT INTO roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)
          VALUES ('${link}','${stop}',0,'${outing}',1,'${payer}',ARRAY['${payer}']::uuid[]);
        INSERT INTO trail_itinerary_requests(id,layout,context_id,plan,trip,viewer,attendees,payers,binding)
          VALUES ('${request}',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'${t.id}','${payer}',
          ARRAY['${payer}']::uuid[],ARRAY['${payer}']::uuid[],jsonb_build_object('currency','USD','stops',jsonb_build_array(
          jsonb_build_object('stop','${stop}','place','${place}','start',extract(epoch FROM timestamptz '${START}')::bigint,
          'duration',3600,'price',100))));
        INSERT INTO trail_itinerary_versions(id,quote,allocations,current)
          VALUES ('${version}',gen_random_uuid(),jsonb_build_array(jsonb_build_object('${payer}',${o.alloc})),${o.current ?? true});`);
      const r = t.original({ payer, status: "scheduled", label: o.label, request, version, stop, generation: 1,
        payments: o.pay ? [o.pay] : [] });
      t.write(`INSERT INTO roam_core_jobs(operation,link,principal,review) SELECT roam,'${link}',principal,repeat('b',64)
          FROM trail_mixed_recoveries WHERE id='${r.recovery}';`);
      t.write(`SET LOCAL session_replication_role = origin;
        SELECT 'matches:'||public.trail_mixed_matches(m,jsonb_build_object('binding',q.binding,'attendees',q.attendees),public.trail_mixed_native(m))
        FROM trail_mixed_recoveries m JOIN trail_itinerary_requests q ON q.id=m.request WHERE m.id='${r.recovery}';
        SET LOCAL session_replication_role = replica;`);
      t.read(payer, o.readVersion === "other" ? randomUUID() : version, o.readGeneration ?? 1);
      const out = t.lines();
      assert.equal(out[0], "matches:true", "the fixture must satisfy the installed matcher");
      return { evidence: JSON.parse(out[1]!) as Evidence, booking: r.booking };
    };
    assert.deepEqual(scenario({ label: "not_required", alloc: 100 }).evidence, established(100, 100));
    assert.deepEqual(scenario({ label: "not_required", alloc: 80 }).evidence, established(100, 80));
    assert.deepEqual(scenario({ label: "captured", pay: { state: "succeeded", amount: 120, fee: 20, captured: 120 }, alloc: 100 }).evidence,
      established(120, 100));
    assert.deepEqual(scenario({ label: "not_required", alloc: 100, readVersion: "other" }).evidence, established(100, 0));
    assert.deepEqual(scenario({ label: "not_required", alloc: 100, readGeneration: 2 }).evidence, established(100, 0));
    assert.deepEqual(scenario({ label: "not_required", alloc: 100, current: false }).evidence, established(100, 0));
    const unknown = scenario({ label: "captured", alloc: 100 });
    assert.deepEqual(unknown.evidence, held(100, [[unknown.booking, "payment_detail_missing"]], 100));
  });
});

describe("4354 through the Payments funding review", { skip: !HAVE_DB }, () => {
  // personalFareExposure runs unchanged. Its store calls reach the migrated functions as
  // service_role on one connection, inside the fixture's transaction, which is rolled back.
  let db: Client;
  before(async () => {
    db = new Client({ connectionString: currentDatabaseUrl() });
    await db.connect();
  });
  after(async () => {
    _setTestServiceClient(null);
    await db?.end();
  });

  let queue: Promise<unknown> = Promise.resolve();
  async function call(name: string, args: Record<string, unknown>) {
    assert.match(name, /^[a-z_]+$/);
    const keys = Object.keys(args);
    for (const k of keys) assert.match(k, /^[a-z_]+$/);
    const values = keys.map((k) => (args[k] === null || args[k] === undefined ? null
      : typeof args[k] === "object" ? JSON.stringify(args[k]) : String(args[k])));
    await db.query("SAVEPOINT rpc; SET LOCAL ROLE service_role");
    try {
      const r = await db.query(`SELECT to_jsonb(public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(",")})) AS v`, values);
      await db.query("RESET ROLE; RELEASE SAVEPOINT rpc");
      return { data: r.rows[0].v as unknown, error: null };
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT rpc; RESET ROLE");
      return { data: null, error: { message: String(error) } };
    }
  }
  const store = { rpc: (name: string, args: Record<string, unknown>) => {
    const next = queue.then(() => call(name, args));
    queue = next.catch(() => undefined);
    return next;
  } } as unknown as SupabaseClient;

  async function within(t: Trip, body: () => Promise<void>) {
    await db.query(`BEGIN; SET LOCAL session_replication_role = replica;\n${t.script()}\nSET LOCAL session_replication_role = origin;`);
    _setTestServiceClient(store);
    try { await body(); } finally {
      _setTestServiceClient(null);
      await db.query("ROLLBACK");
    }
  }
  /** A replacement of 150 reviewed for `payer`, with a private budget and no reserve. */
  const review = (t: Trip, payer: string, budget: number, seen?: (service: unknown) => void, limits?: Record<string, { budget_minor: number; reserve_minor: number }>) =>
    personalFareExposure({ actor: payer, target: t.id, request_id: randomUUID() },
      { version: randomUUID(), generation: 1, quote: randomUUID(), currency: "USD", my_amount: 150,
        my_facts: { budget_minor: budget, reserve_minor: 0, ...(limits ? { currency_limits: limits } : {}) } },
      undefined, seen && ((_snapshot, service) => seen(service)));
  /** A later owner write to the fixture, made the way the fixture itself was written. */
  const later = async (sql: string, params: unknown[]) => {
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query(sql, params);
    await db.query("SET LOCAL session_replication_role = origin");
  };
  const stale = async (evidence: unknown, payer: string, t: Trip) => (await db.query(
    "SELECT $1::jsonb IS DISTINCT FROM public.trail_service_evidence($2,$3,NULL,1,'USD') AS stale", [JSON.stringify(evidence), payer, t.id])).rows[0].stale as boolean;

  it("funds a replacement with exactly enough and refuses it one minor unit short, keeping the original charge", async () => {
    const t = new Trip(), payer = randomUUID(), other = randomUUID();
    t.original({ payer, status: "cancelled_by_buddy", label: "captured", payments: [{ state: "succeeded", captured: 100 }] });
    await within(t, async () => {
      const exact = await review(t, payer, 250), short = await review(t, payer, 249);
      assert.deepEqual(exact.fare_budget, { currency: "USD", selected_credit_minor: "0", known_exposure_minor: "0",
        service_exposure_minor: "100", service_selected_credit_minor: "0", party_reserved_minor: "0", reserve_minor: 0, remaining_minor: "0" });
      assert.equal(short.fare_budget?.remaining_minor, "-1"); // reviewPartyFunding and the dispatch permit refuse below zero
      // Another payer of the same trip carries none of it.
      assert.equal((await review(t, other, 150)).fare_budget?.remaining_minor, "0");
    });
  });

  it("counts an active service and its own charge once", async () => {
    const t = new Trip(), payer = randomUUID();
    t.original({ payer, status: "scheduled", label: "captured", payments: [{ state: "succeeded", amount: 120, fee: 20, captured: 120 }] });
    await within(t, async () => {
      assert.equal((await review(t, payer, 270)).fare_budget?.remaining_minor, "0");
      assert.equal((await review(t, payer, 269)).fare_budget?.remaining_minor, "-1");
    });
  });

  it("refuses every budget while an original charge cannot be established, in any currency limit", async () => {
    const t = new Trip(), payer = randomUUID();
    t.original({ payer, status: "cancelled_by_buddy", label: "captured" });
    await within(t, async () => {
      const held = await review(t, payer, 1_000_000);
      assert.equal(held.fare_budget, null);
      assert.equal((held as { service_reconciliation_required?: boolean }).service_reconciliation_required, true);
    });
    const foreign = new Trip(), sponsor = randomUUID();
    foreign.original({ payer: sponsor, label: "captured", payments: [{ state: "succeeded", captured: 90, amount: 90, currency: "EUR" }] });
    await within(foreign, async () => {
      const held = await review(foreign, sponsor, 1_000_000, undefined, { EUR: { budget_minor: 1_000_000, reserve_minor: 0 } });
      assert.equal(held.fare_budget, null);
    });
  });

  it("follows a confirmed refund and refuses a review read before it", async () => {
    const t = new Trip(), payer = randomUUID();
    const o = t.original({ payer, status: "cancelled_by_buddy", label: "captured", payments: [] });
    const row = t.pay(o.booking, { state: "succeeded", captured: 100 });
    await within(t, async () => {
      let before: unknown;
      assert.equal((await review(t, payer, 250, (s) => { before = s; })).fare_budget?.remaining_minor, "0");
      assert.deepEqual(before, { known: "100", selected: "0" });
      assert.equal(await stale(before, payer, t), false, "the claim accepts the evidence it was given");
      // The processor confirms a refund of the original charge; the webhook updates the row.
      await later("UPDATE rent_buddy_booking_payments SET state='refunded',amount_refunded_minor=100 WHERE id=$1", [row]);
      assert.equal(await stale(before, payer, t), true, "a review read before the refund is stale");
      assert.equal((await review(t, payer, 150)).fare_budget?.remaining_minor, "0");
      assert.equal((await review(t, payer, 149)).fare_budget?.remaining_minor, "-1");
      // A record removed after review never releases it either.
      await later("DELETE FROM rent_buddy_booking_payments WHERE id=$1", [row]);
      assert.equal((await review(t, payer, 1_000_000)).fare_budget, null);
    });
  });
});
