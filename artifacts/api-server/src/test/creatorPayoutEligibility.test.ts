import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";
import pino from "pino";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import creatorEconomyRouter from "../routes/creatorEconomy.js";
import appealsRouter from "../routes/appeals.js";
import type { readCreatorPayoutEligibility } from "../services/creators/creatorPayoutEligibility.js";
import { resolveAppeal } from "../services/appeals/resolveAppeal.js";
import { makeTelemetryDb } from "./helpers/fakeDiscoveryTelemetryDb.js";

const ALICE = "a11ce000-0000-4000-8000-000000000001";
const BOB = "b0b00000-0000-4000-8000-000000000002";
const flagsOn = { creator_attribution_enabled: { enabled: true } };
const mature = { accountMature: true, goodStanding: true, verifiedMinor: null, approvedTrail: false, acceptedContributions: 3, reviewHold: false };
type Answer = NonNullable<Awaited<ReturnType<typeof readCreatorPayoutEligibility>>>;
const byId = (answer: Answer) => Object.fromEntries(answer.checklist.map(check => [check.id, check.state]));
let base: string;
let server: Server;
let db: ReturnType<typeof makeTelemetryDb>;
const path = "/api/creator-economy/me/payout-eligibility";

function install(flags: Record<string, { enabled: boolean }> = flagsOn, rpcValue: unknown = mature, errors: string[] = []) {
  db = makeTelemetryDb({ users: { alice: ALICE, bob: BOB }, flags,
    failReads: Object.fromEntries(errors.map(t => [t, { code: "42P01", message: "synthetic outage" }])),
    rpc: { creator_pilot_checklist_facts: ({ p_creator }) => ({
      data: p_creator === ALICE ? rpcValue : { ...mature, accountMature: false, acceptedContributions: 0, verifiedMinor: true },
      error: null,
    }) },
  });
  db.tables.profiles = [{ id: ALICE, verification_level: "id_verified", account_status: "active" }, { id: BOB, account_status: "active" }];
  db.tables.identity_verifications = [{ id: ALICE, user_id: ALICE, status: "verified", provider_mode: "live", provider: "synthetic", is_over_18: true, created_at: "2026-01-01" }];
  _setTestClient(db.client as any, true);
  _setTestServiceClient(db.client as any);
}

async function request(token?: string, requestPath = path, payload?: unknown) {
  const res = await fetch(base + requestPath, {
    method: payload ? "POST" : "GET", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const body = await res.json() as { payoutEligibility?: Answer; error?: string };
  return { status: res.status, body, cache: res.headers.get("cache-control") };
}
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = pino({ level: "silent" }); next(); });
  app.use("/api", creatorEconomyRouter, appealsRouter);
  server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(() => install());

describe("DC-23 — the creator's invite-only checklist", () => {
  it("requires a session and refuses disabled or absent flags before looking up private facts", async () => {
    assert.equal((await request()).status, 401);
    const offFlags: Array<Record<string, { enabled: boolean }>> = [{}, { creator_attribution_enabled: { enabled: false } }];
    for (const flags of offFlags) {
      install(flags);
      const off = await request("alice");
      assert.equal(off.status, 404);
      assert.equal(off.body.error, "feature_disabled");
      assert.equal(db.rpcCalls.length, 0);
    }
  });
  it("serves approved criteria without treating missing pilot, country, review or payment sources as clearance", async () => {
    const r = await request("alice");
    assert.equal(r.status, 200);
    assert.match(r.cache ?? "", /no-store/);
    const a = r.body.payoutEligibility;
    assert.ok(a);
    assert.deepEqual(byId(a), { invitation: "unknown", adult: "met", account_age: "met", country: "unknown", contributions: "met", standing: "met", reviews: "unknown", identity: "met", tax: "unknown", payout: "unknown" });
    assert.deepEqual([a.status, a.eligible, a.payable], ["awaiting_confirmation", null, false]);
    assert.deepEqual(a.appeal, { pathname: "/appeals", targetType: "creator_payout_eligibility", targetId: ALICE });
    assert.ok(a.nextSteps.length);
    assert.doesNotMatch(JSON.stringify(a), /verification_level|provider_mode|reviewHold|fraud_hold_reason|document_country/);
  });
  it("uses the signed creator despite another user ID in the query and holds a confirmed unmet requirement", async () => {
    const r = await request("bob", path + "?creatorId=" + ALICE);
    assert.equal(r.status, 200);
    const a = r.body.payoutEligibility;
    assert.ok(a);
    assert.deepEqual([a.status, a.eligible, a.payable, a.appeal.targetId], ["on_hold", false, false, BOB]);
    assert.equal(byId(a).adult, "not_met");
    assert.equal(byId(a).contributions, "unknown");
    assert.ok(!JSON.stringify(a).includes(ALICE));
  });
  it("reports a broad review hold and refuses a sandbox identity as payment verification", async () => {
    install(flagsOn, { ...mature, reviewHold: true });
    db.tables.identity_verifications![0].provider_mode = "test";
    const a = (await request("alice")).body.payoutEligibility;
    assert.ok(a);
    assert.equal(a.reason, "Account review required.");
    assert.deepEqual([byId(a).adult, byId(a).identity, byId(a).reviews], ["unknown", "unknown", "not_met"]);
  });
  it("confirms only the invitation and explains an ended invitation without enabling payment", async () => {
    for (const invitation of ["active", "expired", "withdrawn"] as const) {
      install(flagsOn, { ...mature, invitation });
      const response = await request("alice");
      assert.equal(response.status, 200);
      const a = response.body.payoutEligibility;
      assert.ok(a);
      const expected = invitation === "active" ? "met" : "not_met";
      assert.deepEqual([byId(a).invitation, a.payable], [expected, false]);
      assert.deepEqual([byId(a).country, byId(a).reviews, byId(a).tax, byId(a).payout], Array(4).fill("unknown"));
      assert.deepEqual([a.status, a.eligible], invitation === "active" ? ["awaiting_confirmation", null] : ["on_hold", false]);
      assert.ok(!a.nextSteps.includes("Wait for a creator pilot invitation."));
      if (invitation !== "active") assert.ok(a.reason.includes(invitation));
    }
  });
  it("requires current reviews for this invitation, gives existing holds precedence and discloses only the joint result", async () => {
    for (const [invitation, pilotReviews, reviewHold, expected] of [
      ["active", "cleared", false, "met"], ["active", "cleared", true, "not_met"],
      ["active", "held", false, "not_met"], ["active", "unknown", false, "unknown"],
      ["withdrawn", "cleared", false, "unknown"], ["expired", "cleared", false, "unknown"],
    ] as const) {
      install(flagsOn, {...mature, invitation, pilotReviews, reviewHold});
      const result = await request("alice");
      assert.equal(result.status, 200);
      const a = result.body.payoutEligibility!;
      assert.equal(byId(a).reviews, expected);
      assert.deepEqual([byId(a).country, byId(a).tax, byId(a).payout], ["unknown", "unknown", "unknown"]);
      assert.equal(a.payable, false);
      if (expected === "not_met") {
        assert.equal(a.reason, "Account review required.");
        assert.ok(a.nextSteps.includes("Appeal this assessment if you believe the review hold is incorrect."));
      } else if (expected === "unknown" && invitation === "active") {
        assert.ok(a.nextSteps.includes("Wait for both creator pilot reviews to be confirmed."));
      }
      assert.doesNotMatch(JSON.stringify(a), /pilotReviews|decision_id|reviewHold/);
    }
    for (const pilotReviews of [null, true, "approved"]) {
      install(flagsOn, {...mature, invitation: "active", pilotReviews});
      assert.equal((await request("alice")).status, 503);
    }
  });
  it("refuses missing, malformed or unreadable facts without returning a verdict", async () => {
    for (const [facts, errors] of [[null, []], [{}, []], [{ ...mature, invitation: "approved_for_payment" }, []], [{ ...mature, invitation: null }, []], [mature, ["identity_verifications"]], [mature, ["feature_flags"]]] as const) {
      install(flagsOn, facts, [...errors]);
      const r = await request("alice");
      assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"]);
      assert.ok(!r.body.payoutEligibility);
    }
  });
  it("submits an own appeal through the existing queue and cannot confer payment on approval", async () => {
    const appeal = { targetType: "creator_payout_eligibility", targetId: ALICE, reason: "Please review my earlier accepted contributions." };
    assert.equal((await request("bob", "/api/appeals", appeal)).status, 404);
    const own = await request("alice", "/api/appeals", appeal);
    assert.equal(own.status, 201, JSON.stringify(own.body));
    assert.deepEqual(db.tables.appeals?.map(a => [a.target_type, a.target_id, a.appellant_id]), [[appeal.targetType, ALICE, ALICE]]);
    const decision = await resolveAppeal(db.client as any, { id: ALICE, appellant_id: ALICE, target_id: ALICE, target_type: appeal.targetType, resolution_note: null });
    assert.deepEqual(decision, { ok: true, action: "creator_eligibility_reviewed" });
    assert.equal((await request("alice")).body.payoutEligibility?.payable, false);
  });
});

it("keeps all four creator reads private and distinguishes an unavailable switch from a disabled pilot", async () => {
  for (const error of [true, false]) {
    install({}, mature, error ? ["feature_flags"] : []);
    for (const resource of ["impact", "attributions", "earnings", "payout-eligibility"]) {
      const r = await request("alice", "/api/creator-economy/me/" + resource);
      assert.deepEqual([r.status, r.body.error],
        error ? [503, "degraded_unavailable"] : [404, "feature_disabled"], resource);
      assert.match(r.cache ?? "", /no-store/);
      assert.equal(db.rpcCalls.length, 0);
    }
  }
});
