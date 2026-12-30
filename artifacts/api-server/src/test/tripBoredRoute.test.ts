/**
 * §11.3 "I am bored" — GET /trips/:tripId/bored (census-trips TR197): the
 * window containing now and the §13 candidates compiled for it, in one
 * answer, changing nothing.
 *
 * Run: node --import tsx/esm --test src/test/tripBoredRoute.test.ts
 */
import { describe, it, beforeEach, after, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";

import app from "../app.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetTripMetrics } from "../domain/trips/services/tripMetrics.js";
import { _resetOpportunityPortfolios } from "../domain/trips/projections/TripOpportunityProjection.js";
import { _resetTripDecisionLedger } from "../domain/trips/services/TripDecisionLedger.js";
import { makeClient, base } from "./tripHealthProjection.test.js";

const OWNER_ID  = "11111111-1111-1111-1111-111111111111";
const TRIP_ID   = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
type Row = Record<string, any>;
const NEAR = { lat: 48.8600, lng: 2.3600 };

function fixture(): Record<string, Row[]> {
  const t = base();
  t.trip_stages = [{ id: "st1", trip_id: TRIP_ID, sequence: 1, starts_at: "2026-09-12T00:00:00.000Z", ends_at: "2026-09-15T23:59:00.000Z" }];
  t.trip_saved_places = [{ id: "s1", trip_id: TRIP_ID, user_id: OWNER_ID, place_id: null, place_name: "Café Mid", place_type: "cafe", lat: NEAR.lat, lng: NEAR.lng }];
  return t;
}
let server: Server; let port: number;
async function start(): Promise<void> {
  await new Promise<void>((r) => { server = createServer(app); server.listen(0, "127.0.0.1", () => { server.unref(); port = (server.address() as any).port; r(); }); });
}
after(() => { server?.close(); });
const AT = "2026-09-13T12:00:00.000Z"; // the health fixture's NOW: between commitment A (10:00) and B (arrive by 16:00)
async function get(token = "owner-token", at: string | null = AT): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/trips/${TRIP_ID}/bored${at ? `?at=${encodeURIComponent(at)}` : ""}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json().catch(() => null) };
}
function install(tables: Record<string, Row[]>) {
  const c: any = makeClient(tables);
  const calls: Row[] = [];
  c.rpc = async (fn: string, args: Row) => { calls.push({ fn, ...args }); return { data: { ok: true, duplicate: false, version: 9, event_id: "e", sequence: 1, result: {}, contract_version: 2 }, error: null }; };
  _setTestClient(c, true); _setTestServiceClient(c); return { c, calls };
}
beforeEach(async () => { if (!server) await start(); _resetTripMetrics(); _resetOpportunityPortfolios(); _resetTripDecisionLedger(); });

describe("§11.3 GET /bored (TR197)", () => {
  it("answers with the window containing now, its minutes left and the next deadline, the compiled candidates, and says nothing was touched", async () => {
    const { calls } = install(fixture());
    const r = await get();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.now, AT);
    assert.ok(r.body.window, JSON.stringify(r.body));
    assert.equal(r.body.window.position, "between", "noon sits between A and B");
    assert.equal(r.body.window.requiredDestination?.commitmentId, "B", "the deadline that ends the window");
    assert.ok(r.body.window.minutesLeft > 0 && r.body.window.minutesLeft <= 240);
    assert.equal(r.body.nextWindow, null);
    assert.ok(r.body.candidates, "candidates were compiled for the window containing now");
    assert.equal(r.body.candidates.windowId, r.body.window.id);
    assert.ok(Array.isArray(r.body.candidates.executable) && Array.isArray(r.body.candidates.uncertain));
    assert.equal(r.body.candidates.suppressed, false);
    assert.match(r.body.readings.candidates, /compiled for the window containing now/);
    assert.match(r.body.readings.touched, /nothing/);
    const later = await get("owner-token", "2026-09-13T23:30:00.000Z");
    assert.equal(later.status, 200);
    assert.equal(later.body.window?.position ?? null, "after_last", "late evening: after the last commitment, still free");
    const writes = calls.filter((c) => c.p_command && !["RECORD_OPPORTUNITY_CHANGE", "OPEN_FREE_WINDOW", "MARK_COMMITMENT_AT_RISK", "CLEAR_COMMITMENT_RISK"].includes(c.p_command.type));
    assert.deepEqual(writes, [], "no command that changes a commitment, plan or reservation was issued");
  });
  it("asked about a moment in the past, it tells no live report that has ended since", async () => {
    // Read by the real clock, which is long after the trip of the fixture.
    const VENUE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", soon = new Date(Date.now() + 3_600_000).toISOString();
    const told = async (expires_at: string) => {
      _resetOpportunityPortfolios(); _resetTripDecisionLedger();
      const t = fixture();
      t.trip_saved_places = [{ ...t.trip_saved_places![0], place_id: VENUE, place_type: "park" }];
      t.feature_flags = [...t.feature_flags!, ...["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live"].map((flag) => ({ flag, enabled: true }))];
      t.intel_live_promoted_scopes = [{ scope_key: "|closure.state", expires_at: null, withdrawn_at: null }];
      t.intel_state_snapshots = [{ id: "s", subject_id: VENUE, zone_id: "", claim_type: "closure.state", value: { state: "temporarily_closed" }, confidence: 0.8, source_count: 20, privacy_eligible: true, observed_at: AT, computed_at: AT, expires_at, conflict_state: "none", source_class: "firsthand_unverified" }];
      install(t);
      const r = await get();
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.candidates.notExecutable;
    };
    assert.equal(await told(soon), 1, "a report that still holds");
    assert.equal(await told("2026-09-13T13:00:00.000Z"), 0, "a report that held at that moment only");
  });
  it("asked about another moment, it leaves nothing that the crew's next answer is compared with", async () => {
    const { c } = install(fixture()), kept: string[] = [], from = c.from.bind(c);
    c.from = (table: string) => table === "trip_decisions" ? Object.assign(from(table), { insert: async (row: Row) => { if (JSON.stringify(row).includes("opportunity_portfolio")) kept.push(table); return { data: null, error: null }; } }) : from(table);
    mock.timers.enable({ apis: ["Date"], now: Date.parse(AT) });
    try {
      assert.ok((await get("owner-token", "2026-09-13T13:00:00.000Z")).body.candidates);
      assert.equal(kept.length, 0);
      assert.ok((await get("owner-token", null)).body.candidates);
      assert.equal(kept.length, 1, "an ordinary question is kept");
    } finally { mock.timers.reset(); }
  });
  it("a stranger is refused; the gate off is feature_disabled", async () => {
    install(fixture());
    let r = await get("other-token");
    assert.equal(r.status, 403); assert.equal(r.body.reason, "TRIP_AUTH_NOT_CREW");
    const off = fixture(); off.feature_flags = [];
    install(off);
    r = await get();
    assert.equal(r.status, 404); assert.equal(r.body.error, "feature_disabled");
  });
});
