/**
 * The creator-economy HTTP surface over the real routers, the real auth guards
 * and a real PostgreSQL 16 — census-discovery §52 (DC-23, DV-59, DV-74).
 *
 * `routes/creatorEconomy.ts` and `routes/adminCreatorLedger.ts` are mounted on
 * an express app whose Supabase client is `creatorLedgerPsqlClient`: tokens
 * resolve to seeded users, `requireAdmin` reads the seeded `profiles.role`, and
 * every ledger read and write runs against 2920/2921/2930/3385/3386/3387. The
 * flag is answered in memory; the harness row stays FALSE.
 *
 *   RT1  a creator reads their OWN ledger, and cannot name another's
 *   RT2  flag off answers feature_disabled on every read — never an empty ledger
 *   RT3  no token / a bad token is 401 and reads nothing
 *   RT4  a non-admin cannot hold; an admin's hold is written WITH its audit row
 *   RT5  release, reversal, and their refusals over HTTP; the audit trail reads back
 *   RT6  the earnings response is finished figures — nothing for a client to compute
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { randomUUID } from "node:crypto";
import { HAVE_DB, creatorLedgerPurgeSql, exec, rows, scalar, seedUser } from "./localDb.js";
import { creatorPsqlClient, lit } from "./creatorLedgerPsqlClient.js";
import { _setTestClient } from "../../lib/http.js";
import { readMyCreatorLedger } from "../../services/creators/CreatorLedgerReader.js";
import creatorEconomyRouter from "../../routes/creatorEconomy.js";
import adminCreatorLedgerRouter from "../../routes/adminCreatorLedger.js";
import appealsRouter from "../../routes/appeals.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import {
  bookCreatorEarningUnderRule,
  readCreatorTypeCoverage,
  recordCreatorAttributionUnderRule,
} from "../../services/creators/CreatorAttributionService.js";

const FLAG = "creator_attribution_enabled";
const VERSION = "creator-rules/travel-partner/v911";
let creatorA = "", creatorB = "", admin = "";
const users: string[] = [];
const tokens: Record<string, string> = {};
let server: http.Server | null = null;
let base = "";
let flagOn = true;

function call(method: string, path: string, token: string | null, body?: unknown): Promise<{ status: number; body: any; cacheControl?: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({
      hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    }, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => { let b: any; try { b = JSON.parse(raw); } catch { b = raw; } resolve({ status: res.statusCode ?? 0, body: b, cacheControl: res.headers["cache-control"] }); });
    });
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

/** The client the routes see: the flag answered from `flagOn`, tokens from the seed. */
function install() {
  _setTestClient(creatorPsqlClient({ flags: flagOn ? { [FLAG]: true } : {}, tokens }), true);
}

describe("the creator-economy routes over a real database (census-discovery §52)", { skip: !HAVE_DB }, () => {
  let attributionA = "";
  before(async () => {
    creatorA = seedUser("p10rtA"); creatorB = seedUser("p10rtB"); admin = seedUser("p10rtAdmin");
    users.push(creatorA, creatorB, admin);
    exec(`UPDATE public.profiles SET role = 'admin' WHERE id = '${admin}';`);
    tokens["tok-a"] = creatorA; tokens["tok-b"] = creatorB; tokens["tok-admin"] = admin;
    exec(`INSERT INTO public.creator_rule_versions (creator_type, rule_version, params, effective_from, note) VALUES ('travel_partner', ${lit(VERSION)}, '{"creator_share_ppm":700000,"platform_fee_ppm":200000}'::jsonb, now() - interval '1 second', 'TEST FIXTURE (census-discovery §52 routes suite) — not a production rule; deleted after the suite');`);
    flagOn = true;
    install();
    const sc = creatorPsqlClient({ flags: { [FLAG]: true } });
    for (const [creator, gross] of [[creatorA, 10_000], [creatorB, 4_000]] as const) {
      const s = randomUUID();
      const a = await recordCreatorAttributionUnderRule(sc, {
        creatorType: "travel_partner", subjectId: s, valueEventId: s, beneficiaryUserId: creator,
        weight: 1, confidence: 1, grossRevenueMinor: gross, fraudHold: false, fraudHoldReason: null,
      } as any);
      assert.equal(a.ok, true, JSON.stringify(a));
      if (!a.ok) return;
      if (creator === creatorA) attributionA = a.value.id;
      assert.equal((await bookCreatorEarningUnderRule(sc, a.value.id)).ok, true);
    }
    const app = express();
    app.use(express.json());
    app.use(creatorEconomyRouter);
    app.use(adminCreatorLedgerRouter);
    app.use(appealsRouter);
    await new Promise<void>((res) => { server = app.listen(0, "127.0.0.1", () => res()); });
    const addr = server!.address() as any;
    base = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) await new Promise<void>((res) => server!.close(() => res()));
    exec(
      `${creatorLedgerPurgeSql(users)}\n` +
      `DELETE FROM public.profiles WHERE id IN (${users.map(lit).join(",")});\n` +
      `DELETE FROM auth.users WHERE id IN (${users.map(lit).join(",")});\n` +
      `DELETE FROM public.creator_rule_versions WHERE rule_version = ${lit(VERSION)};`,
    );
  });

  test("RT1. a creator reads their OWN ledger; naming another creator in the request changes nothing", async () => {
    flagOn = true; install();
    const a = await call("GET", "/creator-economy/me/earnings", "tok-a");
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const cee = a.body.earnings.find((b: any) => b.sourceLedger === "creator_earning_entries");
    assert.equal(cee.provisional, 7000);
    const sneaky = await call("GET", `/creator-economy/me/earnings?creatorId=${creatorA}&beneficiary_user_id=${creatorA}`, "tok-b");
    assert.equal(sneaky.status, 200);
    const bCee = sneaky.body.earnings.find((b: any) => b.sourceLedger === "creator_earning_entries");
    assert.equal(bCee.provisional, 2800, "B's own figure, whatever the query string says");
    const conv = await call("GET", "/creator-economy/me/attributions", "tok-b");
    assert.ok(conv.body.attributions.every((c: any) => c.attributionId !== attributionA), "no row of A reaches B");
    const impact = await call("GET", "/creator-economy/me/impact", "tok-a");
    assert.deepEqual(impact.body.impact.outcomes, [{ valueEvent: "verified_booking", attributed: 1, held: 0 }]);
  });

  test("RT2. with the flag off every read answers feature_disabled — not an empty ledger that reads as 'you earned nothing'", async () => {
    flagOn = false; install();
    for (const p of ["/creator-economy/me/earnings", "/creator-economy/me/attributions", "/creator-economy/me/impact", "/creator-economy/me/payout-eligibility"]) {
      const r = await call("GET", p, "tok-a");
      assert.equal(r.status, 404, p);
      assert.equal(r.cacheControl, "private, no-store", p);
      assert.equal(r.body.error, "feature_disabled", p);
    }
    flagOn = true; install();
  });

  test("RT3. no token, or a token nobody issued, is 401 and reads nothing", async () => {
    assert.equal((await call("GET", "/creator-economy/me/earnings", null)).status, 401);
    assert.equal((await call("GET", "/creator-economy/me/earnings", "tok-forged")).status, 401);
    assert.equal((await call("POST", `/admin/creator-ledger/attributions/${attributionA}/hold`, null, { reason: "x" })).status, 401);
  });

  test("RT4. a non-admin cannot hold; an admin's hold lands WITH its audit row, and a second hold is a conflict", async () => {
    const denied = await call("POST", `/admin/creator-ledger/attributions/${attributionA}/hold`, "tok-a", { reason: "self-serve" });
    assert.equal(denied.status, 403);
    assert.equal(scalar(`SELECT count(*) FROM public.creator_attributions WHERE supersedes_id = '${attributionA}'`), "0");
    const noReason = await call("POST", `/admin/creator-ledger/attributions/${attributionA}/hold`, "tok-admin", {});
    assert.equal(noReason.status, 400);
    const held = await call("POST", `/admin/creator-ledger/attributions/${attributionA}/hold`, "tok-admin", { reason: "self_booking_loop" });
    assert.equal(held.status, 201, JSON.stringify(held.body));
    const audit = rows<any>(`SELECT action, actor_kind, actor_user_id, reason FROM public.creator_ledger_audit_events WHERE attribution_id = '${attributionA}'`);
    assert.deepEqual(audit, [{ action: "hold_placed", actor_kind: "admin", actor_user_id: admin, reason: "self_booking_loop" }]);
    const again = await call("POST", `/admin/creator-ledger/attributions/${attributionA}/hold`, "tok-admin", { reason: "again" });
    assert.deepEqual([again.status, again.body.reason], [409, "already_held"]);
    const mine = await call("GET", "/creator-economy/me/earnings", "tok-a");
    const cee = mine.body.earnings.find((b: any) => b.sourceLedger === "creator_earning_entries");
    assert.deepEqual([cee.provisional, cee.held, cee.available], [0, 7000, 0], "the creator sees it HELD, never payable");
  });

  test("RT5. release and reversal over HTTP, each audited; a repeat reversal is a conflict; the trail reads back whole", async () => {
    const rel = await call("POST", `/admin/creator-ledger/attributions/${attributionA}/release`, "tok-admin", { reason: "support verified the bookings" });
    assert.equal(rel.status, 201, JSON.stringify(rel.body));
    const trail = await call("GET", `/admin/creator-ledger/attributions/${attributionA}/audit`, "tok-admin");
    assert.equal(trail.status, 200);
    const tk = trail.body.entries.find((e: any) => e.entry_reason === "revenue_share").transaction_key;
    const rev = await call("POST", "/admin/creator-ledger/transactions/reverse", "tok-admin", { transactionKey: tk, reason: "refund" });
    assert.equal(rev.status, 201, JSON.stringify(rev.body));
    const rev2 = await call("POST", "/admin/creator-ledger/transactions/reverse", "tok-admin", { transactionKey: tk, reason: "refund" });
    assert.deepEqual([rev2.status, rev2.body.reason], [409, "already_reversed"]);
    const after = await call("GET", `/admin/creator-ledger/attributions/${attributionA}/audit`, "tok-admin");
    assert.deepEqual(after.body.audit.map((a: any) => a.action), ["hold_placed", "hold_released", "reversed"]);
    assert.deepEqual(after.body.unbalancedTransactions, []);
    const nonAdmin = await call("GET", `/admin/creator-ledger/attributions/${attributionA}/audit`, "tok-b");
    assert.equal(nonAdmin.status, 403);
    const badId = await call("GET", "/admin/creator-ledger/attributions/not-a-uuid/audit", "tok-admin");
    assert.equal(badId.status, 400);
  });

  test("RT6. `11` §6 — the earnings response is finished figures; it carries no rate, percentage or params to compute with", async () => {
    const r = await call("GET", "/creator-economy/me/earnings", "tok-a");
    assert.equal(r.status, 200);
    for (const b of r.body.earnings) {
      for (const k of ["provisional", "held", "reversedNet", "lifetimeNet", "available"]) assert.equal(typeof b[k], "number", k);
      assert.equal(b.lifetimeNet, b.provisional + b.held + b.reversedNet);
      assert.equal(b.available, 0);
    }
    assert.match(r.body.availableReason, /07 §4/);
    const text = JSON.stringify(r.body);
    assert.ok(!/ppm|params|percent|rate"/i.test(text), "the response hands the client something to compute an earning with");
    const cee = r.body.earnings.find((b: any) => b.sourceLedger === "creator_earning_entries");
    assert.equal(cee.provisional, 0, "the reversed revenue share is no longer provisional");
    assert.equal(cee.reversedNet, 0, "the reversal pair nets to zero");
  });
  test("creator coverage matches complete ledger counts at the same cut of the fixture", async () => {
    const report = await readCreatorTypeCoverage(creatorPsqlClient({ flags: { [FLAG]: true } }));
    assert.ok(report.ok, JSON.stringify(report));
    for (const row of report.value) {
      const type = lit(row.creatorType);
      assert.equal(row.attributionsRecorded, Number(scalar(`SELECT count(*) FROM public.creator_attributions WHERE creator_type=${type}`)));
      assert.equal(row.attributionsWithValueEvent, Number(scalar(`SELECT count(*) FROM public.creator_attributions WHERE creator_type=${type} AND attribution_basis='recorded_value_event'`)));
      assert.equal(row.earningEntriesRecorded, Number(scalar(`SELECT count(*) FROM public.creator_earning_entries WHERE creator_type=${type}`)));
      assert.equal(row.ruleVersionInForce, scalar(`SELECT rule_version FROM public.creator_rule_versions WHERE creator_type=${type} AND effective_from <= now() ORDER BY effective_from DESC LIMIT 1`));
    }
    const itinerary = report.value.find(row => row.creatorType === "itinerary_creator")!;
    const enabled = scalar("SELECT enabled FROM public.feature_flags WHERE flag='discovery_confirmed_tour_use'");
    assert.deepEqual(itinerary.confirmedItineraryUses, enabled === "t"
      ? { status: "available", count: Number(scalar("SELECT coalesce(sum(confirmed_uses),0) FROM authz.tour_revision_use_totals")) }
      : { status: enabled === "f" ? "disabled" : "unavailable" });
    for (const role of ["anon", "authenticated"]) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}', 'public.creator_type_coverage_snapshot()', 'EXECUTE')`), "f");
    }
  });
  test("RT7. pilot checklist uses only the signed-in creator's evidence across the four reads", async () => {
    exec(`UPDATE auth.users SET created_at=now()-interval '31 days' WHERE id='${creatorA}';
      UPDATE auth.users SET created_at=now()-interval '29 days' WHERE id='${creatorB}';
      INSERT INTO public.trails(slug,title,created_by,review_state)
      VALUES ('pilot-' || '${creatorA}', 'Synthetic approved Trail', '${creatorA}', 'approved');`);
    try {
      const endpoint = "/creator-economy/me/payout-eligibility";
      const a = await call("GET", endpoint, "tok-a"), b = await call("GET", endpoint + "?creatorId=" + creatorA, "tok-b");
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal(b.status, 200, JSON.stringify(b.body));
      const states = (answer: any) => Object.fromEntries(answer.checklist.map((c: any) => [c.id, c.state]));
      assert.equal(states(a.body.payoutEligibility).account_age, "met");
      assert.equal(states(a.body.payoutEligibility).contributions, "met");
      assert.equal(states(b.body.payoutEligibility).account_age, "not_met");
      assert.equal(states(b.body.payoutEligibility).contributions, "unknown");
      assert.equal(b.body.payoutEligibility.payable, false);
      assert.equal(b.body.payoutEligibility.appeal.targetId, creatorB);
      const trail = scalar(`SELECT id FROM public.trails WHERE slug='pilot-' || '${creatorA}'`)!;
      exec(`INSERT INTO public.trail_content_suggestions(trail_id,source_type,source_id,relationship,suggested_by,owner_id,state,decided_at)
        SELECT '${trail}', 'place', gen_random_uuid(), 'supporting','${creatorB}','${creatorA}',state,CASE WHEN state='accepted' THEN now() END
        FROM unnest(ARRAY['accepted','accepted','pending']) state;`);
      const contribution = async () => states((await call("GET", endpoint, "tok-b")).body.payoutEligibility).contributions;
      assert.equal(await contribution(), "unknown");
      exec(`UPDATE public.trail_content_suggestions SET state='accepted',decided_at=now() WHERE trail_id='${trail}' AND state='pending'`);
      assert.equal(await contribution(), "met");
      // Use one database statement so the read has exactly the same clock as the boundary fixture.
      exec(`DO $boundary$
        DECLARE suggestion uuid; cutoff timestamptz := statement_timestamp() - interval '2160 hours';
          boundary record; counted integer;
        BEGIN
          SELECT id INTO STRICT suggestion FROM public.trail_content_suggestions WHERE trail_id='${trail}' ORDER BY id LIMIT 1;
          FOR boundary IN SELECT * FROM (VALUES (interval '1 microsecond',3), (interval '0',2), (interval '-1 microsecond',2)) AS cases(delta,expected) LOOP
            UPDATE public.trail_content_suggestions SET decided_at=cutoff + boundary.delta WHERE id=suggestion;
            SELECT (public.creator_pilot_checklist_facts('${creatorB}')->>'acceptedContributions')::integer INTO counted;
            IF counted IS DISTINCT FROM boundary.expected THEN
              RAISE EXCEPTION 'suggestion at cutoff + %: expected %, got %', boundary.delta, boundary.expected, counted;
            END IF;
          END LOOP;
        END $boundary$;`);
      assert.equal(scalar(`SELECT count(*) FROM public.trail_content_suggestions WHERE trail_id='${trail}'`), "3", "all rows remain physically present");
      assert.equal(await contribution(), "unknown", "an expired third suggestion cannot qualify the creator between purge runs");
      exec(`INSERT INTO public.trail_content_suggestions(trail_id,source_type,source_id,relationship,suggested_by,owner_id,state,decided_at)
        VALUES ('${trail}','place',gen_random_uuid(),'supporting','${creatorB}','${creatorA}','accepted',now())`);
      assert.equal(await contribution(), "met", "the two current neighbors plus a fresh acceptance meet the threshold");
      const ageFlag = () => scalar(`SELECT public.creator_pilot_checklist_facts('${creatorB}') ->> 'verifiedMinor'`);
      exec(`INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18)
        VALUES ('${creatorB}','synthetic','live','pending',false), ('${creatorB}','synthetic','test','verified',false)`);
      assert.ok(!ageFlag(), "a pending attempt and a test identity cannot classify a creator as underage");
      exec(`INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,failure_reason,is_over_18)
        VALUES ('${creatorB}','synthetic','live','failed','underage',false)`);
      assert.equal(ageFlag(), "true", "an authoritative underage verdict is a recorded entry requirement");
      const db = creatorPsqlClient({ flags: { [FLAG]: true }, tokens });
      _setTestServiceClient(db);
      const appeal = { targetType: "creator_payout_eligibility", targetId: creatorA, reason: "Please review my contribution record." };
      assert.equal((await call("POST", "/appeals", "tok-b", appeal)).status, 404);
      const own = await call("POST", "/appeals", "tok-a", appeal);
      assert.equal(own.status, 201, JSON.stringify(own.body));
      assert.deepEqual([own.body.targetId, own.body.targetType, own.body.state], [creatorA, appeal.targetType, "submitted"]);
      assert.equal(scalar("SELECT has_function_privilege('authenticated','public.creator_pilot_checklist_facts(uuid)','EXECUTE')"), "f");
      assert.equal(scalar("SELECT has_function_privilege('anon','public.creator_pilot_checklist_facts(uuid)','EXECUTE')"), "f");
    } finally {
      _setTestServiceClient(null);
      exec(`DELETE FROM public.appeals WHERE appellant_id='${creatorA}' AND target_type::text='creator_payout_eligibility'; DELETE FROM public.trails WHERE slug='pilot-' || '${creatorA}'`);
    }
  });

  test("RT8. confirmed Local Expert contributions count only intact own awards across ledger pages", async () => {
    const creator = seedUser("p10rtExpert");
    users.push(creator);
    tokens["tok-expert"] = creator;
    install();
    // Force the compensating entry onto a later canonical page than its award.
    const early = '00000000-' + randomUUID().slice(9);
    const late = 'ffffffff-' + randomUUID().slice(9);
    const readCounts = async (token: string, count: number) => {
      const path = `?creatorId=${creator}`;
      const impact = await call("GET", "/creator-economy/me/impact" + path, token);
      const attrs = await call("GET", "/creator-economy/me/attributions" + path, token);
      assert.equal(impact.status, 200);
      assert.equal(attrs.status, 200);
      assert.equal(impact.cacheControl, "private, no-store");
      assert.equal(attrs.cacheControl, "private, no-store");
      assert.equal(impact.body.impact.confirmedFactualContributions, count);
      assert.equal(attrs.body.confirmedFactualContributions, count);
      if (token === "tok-expert") {
        assert.deepEqual(impact.body, { impact: { outcomes: [], seams: 0, confirmedFactualContributions: count } });
        assert.deepEqual(attrs.body, { attributions: [], confirmedFactualContributions: count });
      }
    };
    exec(`INSERT INTO public.intel_reward_ledger (id, actor_id, source, ledger_version, earned_units, qiu, commercial_use_permission) VALUES
      ('${early}', '${creator}', 'local_expert', 'local-expert/v1', 1, 0, true),
      (gen_random_uuid(), '${creator}', 'local_expert', 'local-expert/v1', 1, 0, true),
      (gen_random_uuid(), '${creator}', 'local_expert', 'legacy/v0', 1, 0, true),
      (gen_random_uuid(), '${creator}', 'local_expert', 'local-expert/v1', 1, 2, true),
      (gen_random_uuid(), '${creator}', 'local_expert', 'local-expert/v1', 2, 0, true);
      INSERT INTO public.intel_reward_ledger (actor_id, source, ledger_version, earned_units, qiu)
      SELECT '${creator}', 'other', 'local-expert/v1', 1, 0 FROM generate_series(1, 250);`);
    await readCounts("tok-expert", 2);
    await readCounts("tok-b", 0);
    exec(`INSERT INTO public.intel_reward_ledger (id, actor_id, source, ledger_version, earned_units, reverses_entry_id, commercial_use_permission)
      VALUES ('${late}', '${creator}', 'reversal:correction', 'local-expert/v1', -1, '${early}', true);`);
    await readCounts("tok-expert", 1);
    assert.equal(scalar(`SELECT count(*) FROM public.creator_attributions WHERE beneficiary_user_id = '${creator}'`), "0");
    exec(`DELETE FROM public.profiles WHERE id = '${creator}'`);
    assert.equal(scalar(`SELECT count(*) FROM public.intel_reward_ledger WHERE actor_id = '${creator}'`), "0");
    await readCounts("tok-b", 0);
  });

  test("a private pilot invitation has exact validity boundaries and only affects its recipient's checklist", async () => {
    const endpoint = "/creator-economy/me/payout-eligibility";
    const read = async (token: string) => {
      const response = await call("GET", endpoint + "?creatorId=" + creatorA, token);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.cacheControl, "private, no-store");
      const answer = response.body.payoutEligibility;
      assert.equal(answer.payable, false);
      assert.equal(answer.checklist.find((v: any) => v.id === "tax").state, "unknown");
      assert.equal(answer.checklist.find((v: any) => v.id === "payout").state, "unknown");
      return answer.checklist.find((v: any) => v.id === "invitation").state;
    };
    const first = randomUUID(), next = randomUUID();
    assert.equal(await read("tok-a"), "unknown");
    const record = (id: string, stamp: string, replaces: string | null = null) => scalar(
      `SELECT public.record_creator_pilot_invitation('${creatorA}','${id}',${stamp},NULL,${replaces ? lit(replaces) : "NULL"})`);
    const withdraw = (id: string) => scalar(`SELECT public.withdraw_creator_pilot_invitation('${creatorA}','${id}')`);
    const issued = lit(scalar("SELECT (clock_timestamp() - interval '2 hours')::text")!);
    assert.equal(record(first, issued), "t");
    assert.equal(record(first, issued), "t");
    assert.equal(record(first, "now()"), "f");
    assert.equal(record(next, "now()"), "f");
    assert.equal(await read("tok-a"), "met");
    assert.equal(await read("tok-b"), "unknown");
    exec(`DO $clock$
      DECLARE stamp timestamptz := statement_timestamp(); boundary record; observed text;
      BEGIN
        FOR boundary IN SELECT * FROM (VALUES
          (stamp + interval '1 microsecond', NULL::timestamptz, 'unknown'),
          (stamp, stamp + interval '1 microsecond', 'active'),
          (stamp - interval '1 second', stamp, 'expired'),
          (stamp - interval '1 second', stamp - interval '1 microsecond', 'expired')
        ) b(issued, expires, expected) LOOP
          UPDATE public.creator_pilot_invitations SET issued_at=boundary.issued, expires_at=boundary.expires
            WHERE creator_id='${creatorA}';
          SELECT public.creator_pilot_checklist_facts('${creatorA}')->>'invitation' INTO observed;
          IF observed IS DISTINCT FROM boundary.expected THEN RAISE EXCEPTION 'expected %, saw %',boundary.expected,observed; END IF;
        END LOOP;
        -- A scheduled invitation withdrawn before its start was never available to the creator.
        UPDATE public.creator_pilot_invitations SET issued_at=stamp - interval '1 day',
          withdrawn_at=stamp - interval '2 days', expires_at=NULL WHERE creator_id='${creatorA}';
        IF public.creator_pilot_checklist_facts('${creatorA}')->>'invitation' IS DISTINCT FROM 'unknown'
          THEN RAISE EXCEPTION 'a cancelled future invitation was disclosed'; END IF;
        UPDATE public.creator_pilot_invitations SET issued_at=stamp - interval '1 day',
          withdrawn_at=NULL, expires_at=stamp WHERE creator_id='${creatorA}';
      END $clock$;`);
    assert.equal(await read("tok-a"), "not_met");
    const stamp = lit(scalar("SELECT clock_timestamp()::text")!);
    assert.equal(record(next, stamp, first), "t");
    assert.equal(record(next, stamp, first), "t");
    assert.equal(withdraw(first), "f");
    assert.equal(await read("tok-a"), "met");
    assert.equal(withdraw(next), "t");
    const withdrawn = scalar(`SELECT withdrawn_at FROM public.creator_pilot_invitations WHERE creator_id='${creatorA}'`);
    assert.equal(withdraw(next), "t");
    assert.equal(scalar(`SELECT withdrawn_at FROM public.creator_pilot_invitations WHERE creator_id='${creatorA}'`), withdrawn);
    assert.equal(record(next, stamp, first), "f");
    assert.equal(await read("tok-a"), "not_met");
    assert.equal(await read("tok-b"), "unknown");
    const scheduled = randomUUID(), restored = randomUUID();
    assert.equal(record(scheduled, "now() + interval '1 day'", next), "t");
    assert.equal(await read("tok-a"), "unknown");
    assert.equal(withdraw(scheduled), "t");
    assert.equal(record(restored, "now()", scheduled), "t");
    assert.equal(await read("tok-a"), "met");
    assert.equal(withdraw(scheduled), "f");
    for (const role of ["anon", "authenticated", "service_role"]) {
      for (const fn of ["record_creator_pilot_invitation(uuid,uuid,timestamptz,timestamptz,uuid)", "withdraw_creator_pilot_invitation(uuid,uuid)"]) {
        assert.equal(scalar(`SELECT has_function_privilege('${role}', 'public.${fn}', 'EXECUTE')`), "f");
      }
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        assert.equal(scalar(`SELECT has_table_privilege('${role}', 'public.creator_pilot_invitations', '${privilege}')`), "f");
      }
    }
  });

  test("independent reviews expire at the recorded instant and cannot follow a withdrawn or replaced invitation", async () => {
    const person = seedUser("pilot-review");
    users.push(person);
    tokens["tok-review"] = person;
    const invite = randomUUID(), fraud = randomUUID(), compliance = randomUUID();
    const update = (kind: string, id: string, outcome: string, when: string, expiry = "NULL", replaces = "NULL") =>
      scalar(`SELECT public.record_creator_pilot_review('${person}','${invite}',${lit(kind)},'${id}',${lit(outcome)},${when},${expiry},${replaces})`);
    const result = async () => {
      const response = await call("GET", "/creator-economy/me/payout-eligibility", "tok-review");
      assert.equal(response.status, 200);
      const answer = response.body.payoutEligibility;
      assert.equal(answer.payable, false);
      return answer.checklist.find((c: {id: string}) => c.id === "reviews").state;
    };
    const then = "statement_timestamp()-interval '1 hour'";
    assert.equal(scalar(`SELECT record_creator_pilot_invitation('${person}','${invite}',statement_timestamp()-interval '1 day')`), "t");
    assert.equal(await result(), "unknown");
    assert.equal(update("fraud", fraud, "cleared", then), "t");
    assert.equal(await result(), "unknown");
    assert.equal(update("compliance", compliance, "cleared", then), "t");
    assert.equal(await result(), "met");
    exec(`DO $test$
      DECLARE cutoff timestamptz := statement_timestamp(); delta interval; actual text;
      BEGIN
        FOREACH delta IN ARRAY ARRAY[interval '-1 microsecond', interval '0', interval '1 microsecond'] LOOP
          UPDATE public.creator_pilot_reviews SET expires_at=cutoff+delta
            WHERE creator_id='${person}' AND kind='fraud';
          SELECT public.creator_pilot_checklist_facts('${person}')->>'pilotReviews' INTO actual;
          IF actual IS DISTINCT FROM (CASE WHEN delta>interval '0' THEN 'cleared' ELSE 'unknown' END) THEN
            RAISE EXCEPTION 'wrong decision at expiry: %', actual;
          END IF;
        END LOOP;
      END $test$`);
    const hold = randomUUID();
    assert.equal(update("compliance", hold, "held", "now()", "NULL", lit(compliance)), "t");
    assert.equal(await result(), "not_met");
    assert.equal(update("compliance", randomUUID(), "cleared", "now()", "NULL", lit(compliance)), "f");
    assert.equal(scalar(`SELECT withdraw_creator_pilot_invitation('${person}','${invite}')`), "t");
    assert.equal(scalar(`SELECT count(*) FROM creator_pilot_reviews WHERE creator_id='${person}'`), "0");
    assert.equal(await result(), "unknown");
    assert.equal(update("fraud", randomUUID(), "cleared", "now()"), "f");
  });

  test("account tombstoning and direct Auth deletion each erase creator invitations", () => {
    const tombstone = seedUser("p10retire"), authOnly = seedUser("p10auth");
    users.push(tombstone, authOnly);
    const grant = (id: string) => scalar(`SELECT public.record_creator_pilot_invitation('${id}',gen_random_uuid(),now())`);
    const count = (id: string) => scalar(`SELECT count(*) FROM public.creator_pilot_invitations WHERE creator_id='${id}'`);
    assert.equal(grant(tombstone), "t");
    assert.equal(grant(authOnly), "t");
    const reviewCount = (id: string) => scalar(`SELECT count(*) FROM public.creator_pilot_reviews WHERE creator_id='${id}'`);
    for (const id of [tombstone, authOnly]) {
      assert.equal(scalar(`SELECT public.record_creator_pilot_review(creator_id,invitation_id,'fraud',gen_random_uuid(),'cleared',now())
        FROM public.creator_pilot_invitations WHERE creator_id='${id}'`), "t");
    }
    exec(`UPDATE public.profiles SET account_status='deleted' WHERE id='${tombstone}'`);
    assert.equal(count(tombstone), "0");
    assert.equal(count(authOnly), "1");
    assert.equal(reviewCount(tombstone), "0");
    assert.equal(reviewCount(authOnly), "1");
    assert.equal(grant(tombstone), "f");
    assert.equal(scalar(`SELECT count(*) FROM auth.users WHERE id='${tombstone}'`), "1");
    exec(`DELETE FROM auth.users WHERE id='${authOnly}'`);
    assert.equal(count(authOnly), "0");
    assert.equal(reviewCount(authOnly), "0");
  });

  test("RT9. inconsistent or unreadable ledger pages never produce a partial account summary", async () => {
    const sc = creatorPsqlClient({ flags: { [FLAG]: true } });
    for (const pageSize of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001]) {
      const result = await readMyCreatorLedger(sc, creatorA, { pageSize });
      assert.ok(!result.ok && result.reason === "degraded_unavailable");
    }
    // An intervening insert or deletion can shift offsets even with an unchanged
    // total. Return duplicate, out-of-order or inconsistent second pages.
    for (const [secondId, total] of [["b", 2], ["a", 2], [null, 2], ["c", 3]] as const) {
      const client = { ...sc, from(table: string) {
        if (table !== "creator_attributions") return sc.from(table);
        const query = {
          select() { return query; }, eq() { return query; }, order() { return query; },
          range(offset: number) {
            const id = offset === 0 ? "b" : secondId;
            return { data: id ? [{ id }] : [], error: null, count: offset === 0 ? 2 : total };
          },
        };
        return query;
      } };
      const result = await readMyCreatorLedger(client, creatorA, { pageSize: 1 });
      assert.ok(!result.ok && result.reason === "degraded_unavailable");
    }
  });

});
