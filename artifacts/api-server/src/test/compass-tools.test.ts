/**
 * Compass Phase 4 — tool calling tests.
 *
 * Covers:
 *  A. Privacy guards: sanitizeToolResult strips coordinates and private keys
 *  B. search_places: candidates are DB-backed, coordinate-free, honest when empty
 *  C. search_events: blocked hosts filtered out
 *  D. get_circle_activity: permission-gated (no circles → honest empty)
 *  E. check_trip_conflicts: overlap detection
 *  F. add_to_trip: proposal only — no write; authorization enforced
 *  G. /compass/ask loop: tool calls + results persisted in message payload,
 *     pendingProposals surfaced on the response
 *  H. Confirmation flow: confirm executes exactly once (re-authorized),
 *     decline never writes, double-resolve is rejected
 *
 * Runtime: node:test. Run: node --import tsx/esm --test src/test/compass-tools.test.ts
 */

import { describe, it, before, after, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { failPlanPrivacyRead } from "./helpers/failPlanPrivacyRead.js";
import { createServer, type Server } from "node:http";
import express, { type Express } from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestOpenAI } from "../lib/openai.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import {
  executeCompassTool,
  sanitizeToolResult,
  COMPASS_TOOL_DEFINITIONS,
} from "../compass/CompassTools.js";
import { RESTRICTION_SENTENCES } from "../lib/discoveryTrustGate.js";
import type { CompassProfile } from "../compass/types.js";

// ── Constants ─────────────────────────────────────────────────────────────────

const ALICE_ID = "a1a1a1a1-aaaa-aaaa-aaaa-000000000001";
const BOB_ID   = "b2b2b2b2-bbbb-bbbb-bbbb-000000000002";
const TRIP_ID  = "eeee0000-eeee-eeee-eeee-000000000001";
const PLACE_ID = "f0f0f0f0-ffff-ffff-ffff-000000000001";
const CONV_ID  = "cccc0000-cccc-cccc-cccc-000000000001";

function profileFor(overrides: Partial<CompassProfile> = {}): CompassProfile {
  return {
    userId: ALICE_ID,
    blockedUserIds: [],
    blockerUserIds: [],
    mutedUserIds: [],
    ...overrides,
  } as unknown as CompassProfile;
}

// ── Fake Supabase client ──────────────────────────────────────────────────────

type Db = Record<string, any[]>;

function makeDb(overrides: Db = {}): Db {
  return {
    feature_flags: [{ flag: "COMPASS_ENABLED", enabled: true }],
    compass_conversations: [],
    compass_conversation_messages: [],
    compass_profiles: [],
    compass_user_preferences: [],
    user_hashtag_follows: [],
    profiles: [],
    user_location_state: [],
    trips: [],
    trip_members: [],
    trip_plan_items: [],
    discovery_places: [],
    events: [],
    circles: [],
    circle_memberships: [],
    blocks: [],
    user_follows: [],
    user_interactions: [],
    ...overrides,
  };
}

function makeClient(db: Db) {
  const inserts: Record<string, any[]> = {};

  function builder(table: string, rows: any[]) {
    let filtered = [...rows];
    let inserted: any = null;

    const likeFilter = (col: string, pat: string) => {
      const re = new RegExp("^" + String(pat).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*") + "$", "i");
      filtered = filtered.filter((r) => re.test(String(r[col] ?? "")));
    };

    const b: any = {
      select: (_c?: string) => b,
      eq:  (col: string, val: any) => { filtered = filtered.filter((r) => r[col] === val); return b; },
      neq: (col: string, val: any) => { filtered = filtered.filter((r) => r[col] !== val); return b; },
      in:  (col: string, vals: any[]) => { filtered = filtered.filter((r) => vals.includes(r[col])); return b; },
      is:  (col: string, val: any) => { filtered = filtered.filter((r) => (val === null ? r[col] == null : r[col] === val)); return b; },
      gte: (col: string, val: any) => { filtered = filtered.filter((r) => String(r[col] ?? "") >= String(val)); return b; },
      lte: (col: string, val: any) => { filtered = filtered.filter((r) => String(r[col] ?? "") <= String(val)); return b; },
      ilike: (col: string, pat: string) => { likeFilter(col, pat); return b; },
      like:  (col: string, pat: string) => { likeFilter(col, pat); return b; },
      or:  (_expr: string) => b, // free-text OR is a no-op in the fake — rows pass through
      not: () => b,
      order: () => b,
      limit: (n: number) => { filtered = filtered.slice(0, n); return b; }, range: (from: number, to: number) => { filtered = filtered.slice(from, to + 1); return b; },
      maybeSingle: () => Promise.resolve({ data: filtered[0] ?? null, error: null }),
      single: () => Promise.resolve(
        inserted !== null
          ? { data: inserted, error: null }
          : { data: filtered[0] ?? null, error: filtered[0] ? null : { message: "no rows" } },
      ),
      then: (resolve: any) => resolve({ data: filtered, error: null }),
      update: () => b,
      insert: (payload: any) => {
        const row = { id: `row_${Math.random().toString(36).slice(2)}`, ...(Array.isArray(payload) ? payload[0] : payload), created_at: new Date().toISOString(), last_active_at: new Date().toISOString() };
        inserted = row;
        (inserts[table] ??= []).push(row);
        (db[table] ??= []).push(row);
        return b;
      },
    };
    return b;
  }

  return {
    from: (table: string) => builder(table, db[table] ?? []),
    auth: {
      getUser: async (token: string) =>
        token === "test-token"
          ? { data: { user: { id: ALICE_ID } }, error: null }
          : { data: { user: null }, error: { message: "not authed" } },
    },
    _getInserts: () => inserts,
  } as any;
}

// ── A. sanitizeToolResult ─────────────────────────────────────────────────────

describe("A. Privacy guard — sanitizeToolResult", () => {
  it("strips coordinate and private keys recursively", () => {
    const dirty = {
      name: "Cafe",
      lat: 10.3, lng: 123.9, latitude: 1, longitude: 2, location_lat: 3,
      email: "x@y.z", phone: "123", address: "Exact St 4", notes: "secret",
      host_id: BOB_ID, owner_id: BOB_ID,
      nested: [{ title: "ok", lng: 5, expo_push_token: "tok" }],
    };
    const clean = sanitizeToolResult(dirty) as any;
    assert.equal(clean.name, "Cafe");
    for (const k of ["lat", "lng", "latitude", "longitude", "location_lat", "email", "phone", "address", "notes", "host_id", "owner_id"]) {
      assert.ok(!(k in clean), `${k} should be stripped`);
    }
    assert.equal(clean.nested[0].title, "ok");
    assert.ok(!("lng" in clean.nested[0]));
    assert.ok(!("expo_push_token" in clean.nested[0]));
  });
});

// ── B–F. Tool executor ────────────────────────────────────────────────────────

describe("B. search_places", () => {
  it("ranks a wider candidate pool before applying the requested result limit", async () => {
    const db = makeDb({ discovery_places: [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `p-misfit-${i}`, status: "active", name: `Golf ${i}`, category: "golf", city: "Oslo", rating: 3.0 })),
      { id: PLACE_ID, status: "active", name: "Reef Dive Shop", category: "diving", city: "Cebu", rating: 4.5, saved_count: 40 },
    ] });
    const profile = profileFor({ travelStyles: ["diving"], currentCity: "Cebu" });
    const result = await executeCompassTool(makeClient(db), ALICE_ID, profile, "search_places", { limit: 1 }) as { candidates: Array<{ id: string }> };
    assert.deepEqual(result.candidates.map(c => c.id), [PLACE_ID], "a better match after the first result must still compete");
  });

  it("returns DB-backed candidates with no coordinates", async () => {
    const db = makeDb({
      discovery_places: [
        { id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu", neighborhood: "Busay", rating: 4.6, verified: true, blurb: "views", lat: 10.35, lng: 123.87 },
      ],
    });
    const result: any = await executeCompassTool(makeClient(db), ALICE_ID, profileFor(), "search_places", { city: "Cebu" });
    assert.equal(result.candidates.length, 1);
    const c = result.candidates[0];
    assert.equal(c.id, PLACE_ID);
    assert.ok(c.name.includes("Lantaw Cafe"), "name should be present (UGC-wrapped)");
    assert.ok(c.name.startsWith("<portava:ugc>"), "UGC text must be delimiter-wrapped");
    assert.ok(!("lat" in c) && !("lng" in c), "coordinates must never reach the model");
  });

  it("returns an honest empty result when nothing matches", async () => {
    const result: any = await executeCompassTool(makeClient(makeDb()), ALICE_ID, profileFor(), "search_places", { city: "Nowhere" });
    assert.deepEqual(result.candidates, []);
    assert.ok(String(result.info).toLowerCase().includes("no matching"), "must say honestly that nothing was found");
  });

  it("Phase 7: candidates are pipeline-ranked and carry compassMatch/communityScore/whyThis", async () => {
    const db = makeDb({
      discovery_places: [
        // Misfit: wrong city, no interest overlap
        { id: "p-misfit", status: "active", name: "Golf Club", category: "golf", city: "Oslo", rating: 3.0, saved_count: 0 },
        // Fit: matches interests + current city
        { id: "p-fit", status: "active", name: "Reef Dive Shop", category: "diving", city: "Cebu", rating: 4.5, saved_count: 40 },
      ],
    });
    const profile = profileFor({ travelStyles: ["diving"], currentCity: "Cebu" } as any);
    const result: any = await executeCompassTool(makeClient(db), ALICE_ID, profile, "search_places", {});
    assert.equal(result.ranked, true, "search must report engine ranking");
    assert.equal(result.candidates.length, 2);
    assert.equal(result.candidates[0].id, "p-fit", "personal-fit candidate must be ranked first by the engine");
    const top = result.candidates[0];
    assert.equal(typeof top.compassMatch, "number");
    assert.equal(typeof top.communityScore, "number");
    assert.ok(typeof top.whyThis === "string" && top.whyThis.length > 0, "whyThis must be grounded text");
    assert.ok(top.compassMatch > result.candidates[1].compassMatch, "fit item has higher Compass Match");
  });

  it("Phase 7: when the pipeline gates out ALL candidates (kill-switch) the tool returns empty — never the raw list", async () => {
    const db = makeDb({
      feature_flags: [{ flag: "COMPASS_SUGGESTION_SAFETY_BLOCK", enabled: true }],
      discovery_places: [
        { id: "p-1", status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu", rating: 4.6 },
        { id: "p-2", status: "active", name: "Reef Dive Shop", category: "diving", city: "Cebu", rating: 4.5 },
      ],
    });
    const result: any = await executeCompassTool(makeClient(db), ALICE_ID, profileFor(), "search_places", { city: "Cebu" });
    assert.deepEqual(result.candidates, [], "gated-out candidates must NOT fall back to the raw DB list");
  });
});

describe("C. search_events", () => {
  it("finds relevant visible events beyond the early rows and caps the ranked result", async () => {
    const future = new Date(Date.now() + 86400_000).toISOString();
    const event = { starts_at: future, state: "published", visibility: "public", country: "PH" };
    const db = makeDb({ events: [
      ...Array.from({ length: 10 }, (_, i) => ({ ...event, id: `blocked-${i}`, title: `Blocked ${i}`, city: "Cebu", category: "food", host_id: BOB_ID })),
      { ...event, id: "misfit", title: "Chess", city: "Oslo", category: "games", host_id: "safe-host" },
      { ...event, id: "fit", title: "Food crawl", city: "Cebu", category: "food", host_id: "safe-host" },
    ], blocks: [{ blocker_id: ALICE_ID, blocked_id: BOB_ID }] });
    const result = await executeCompassTool(makeClient(db), ALICE_ID, profileFor({ travelStyles: ["food"], currentCity: "Cebu" }), "search_events", { limit: 1 }) as { candidates: Array<{ id: string }> };
    assert.deepEqual(result.candidates.map(c => c.id), ["fit"]);
  });

  it("filters out events hosted by blocked users", async () => {
    const future = new Date(Date.now() + 86400_000).toISOString();
    const db = makeDb({
      events: [
        { id: "ev1", title: "Beach cleanup", city: "Cebu", country: "PH", starts_at: future, category: "outdoors", host_id: BOB_ID, state: "published", visibility: "public" },
        { id: "ev2", title: "Food crawl", city: "Cebu", country: "PH", starts_at: future, category: "food", host_id: "safe-host", state: "published", visibility: "public" },
      ],
      // search_events re-resolves hidden users from the DB per call (so a
      // mid-conversation block takes effect) — the blocks table is the source
      // of truth, not the snapshot arrays.
      blocks: [{ blocker_id: ALICE_ID, blocked_id: BOB_ID }],
    });
    const profile = profileFor({ blockedUserIds: [BOB_ID] });
    const result: any = await executeCompassTool(makeClient(db), ALICE_ID, profile, "search_events", { city: "Cebu" });
    assert.equal(result.candidates.length, 1);
    assert.equal(result.candidates[0].id, "ev2");
    assert.ok(!("host_id" in result.candidates[0]), "host_id must not reach the model");
  });

  it("Phase 7: event candidates are pipeline-ranked with both scores attached", async () => {
    const future = new Date(Date.now() + 86400_000).toISOString();
    const db = makeDb({
      events: [
        { id: "ev-misfit", title: "Chess night", city: "Oslo", country: "NO", starts_at: future, category: "games", host_id: "h1", state: "published", visibility: "public" },
        { id: "ev-fit", title: "Street food crawl", city: "Cebu", country: "PH", starts_at: future, category: "food", host_id: "h2", state: "published", visibility: "public" },
      ],
    });
    const profile = profileFor({ travelStyles: ["food"], currentCity: "Cebu" } as any);
    const result: any = await executeCompassTool(makeClient(db), ALICE_ID, profile, "search_events", {});
    assert.equal(result.ranked, true);
    assert.equal(result.candidates[0].id, "ev-fit", "engine must rank the fitting event first");
    assert.equal(typeof result.candidates[0].compassMatch, "number");
    assert.equal(typeof result.candidates[0].communityScore, "number");
  });
});

describe("D. get_circle_activity", () => {
  it("returns an honest empty result when the user has no circles", async () => {
    const result: any = await executeCompassTool(makeClient(makeDb()), ALICE_ID, profileFor(), "get_circle_activity", {});
    assert.deepEqual(result.circles, []);
    assert.ok(String(result.info).length > 0);
  });

  it("only returns circles the user owns or belongs to, with members block-filtered", async () => {
    const db = makeDb({
      circles: [
        { id: "c1", name: "Cebu crew", owner_id: ALICE_ID },
        { id: "c2", name: "Not my circle", owner_id: "stranger" },
      ],
      circle_memberships: [
        { user_id: ALICE_ID, other_id: BOB_ID, status: "accepted" },
        { user_id: ALICE_ID, other_id: "friend-1", status: "accepted" },
      ],
      profiles: [
        { id: BOB_ID, handle: "bob" },
        { id: "friend-1", handle: "friendly" },
      ],
    });
    const profile = profileFor({ blockedUserIds: [BOB_ID] });
    const result: any = await executeCompassTool(makeClient(db), ALICE_ID, profile, "get_circle_activity", {});
    assert.equal(result.circles.length, 1, "stranger's circle must not appear");
    assert.deepEqual(result.circles[0].memberHandles, ["@friendly"], "blocked member must be filtered");
  });
});

describe("E. check_trip_conflicts", () => {
  it("detects an overlapping trip", async () => {
    const db = makeDb({
      trips: [{ id: TRIP_ID, owner_id: ALICE_ID, title: "Cebu trip", destination_city: "Cebu", start_date: "2026-08-01", end_date: "2026-08-07", status: "upcoming" }],
    });
    const result: any = await executeCompassTool(makeClient(db), ALICE_ID, profileFor(), "check_trip_conflicts", { startDate: "2026-08-05", endDate: "2026-08-10" });
    assert.equal(result.conflicts.length, 1);
    assert.equal(result.conflicts[0].id, TRIP_ID);
  });

  it("returns an honest empty result when nothing overlaps", async () => {
    const result: any = await executeCompassTool(makeClient(makeDb()), ALICE_ID, profileFor(), "check_trip_conflicts", { startDate: "2026-08-05" });
    assert.deepEqual(result.conflicts, []);
  });
});

// ── E2. OD-TRIP-3 — another member's private plan item reaches no Compass tool ──
describe("E2. OD-TRIP-3 — another member's private plan item reaches the model only as a slot", () => {
  const OTHER = "c3c3c3c3-cccc-4ccc-8ccc-000000000003";
  function sharedTripDb(): Db {
    return makeDb({
      trips: [{ id: TRIP_ID, owner_id: OTHER, title: "Cebu trip", destination_city: "Cebu", start_date: "2026-08-01", end_date: "2026-08-07", status: "upcoming" }],
      trip_members: [
        { trip_id: TRIP_ID, user_id: ALICE_ID, role: "member", status: "accepted" },
        { trip_id: TRIP_ID, user_id: OTHER, role: "owner", status: "accepted" },
      ],
      trip_plan_items: [
        { id: "30000000-0000-4000-8000-000000000001", trip_id: TRIP_ID, title: "Alice's dive", day_date: "2026-08-05", status: "confirmed", removed_at: null, creator_id: ALICE_ID, location_is_private: true , privacy_scope: "crew" },
        { id: "30000000-0000-4000-8000-000000000002", trip_id: TRIP_ID, title: "Rehab clinic", day_date: "2026-08-05", status: "confirmed", removed_at: null, creator_id: OTHER, location_is_private: true , privacy_scope: "crew" },
        { id: "30000000-0000-4000-8000-000000000003", trip_id: TRIP_ID, title: "Unknown flag place", day_date: "2026-08-05", status: "confirmed", removed_at: null, creator_id: OTHER, location_is_private: null , privacy_scope: "crew" },
        { id: "30000000-0000-4000-8000-000000000004", trip_id: TRIP_ID, title: "Group dinner", day_date: "2026-08-05", status: "confirmed", removed_at: null, creator_id: OTHER, location_is_private: false, privacy_scope: "crew" },
      ],
    });
  }

  it("check_trip_conflicts: the viewer's own and the public items keep their titles; the private and NULL-flag ones are 'Private plan'", async () => {
    const result: any = await executeCompassTool(makeClient(sharedTripDb()), ALICE_ID, profileFor(), "check_trip_conflicts", { startDate: "2026-08-05", endDate: "2026-08-06" });
    const wire = JSON.stringify(result);
    assert.match(wire, /Alice's dive/);
    assert.match(wire, /Group dinner/);
    assert.doesNotMatch(wire, /Rehab clinic/, "another member's private title reached the model");
    assert.doesNotMatch(wire, /Unknown flag place/, "an item whose privacy flag is NULL was treated as public");
    assert.equal(result.plannedItems.filter((i: any) => /Private plan/.test(i.title)).length, 2, "the slots are still there");
  });

  // After #650 the Compass readers use lane C's access loader, which honours a sharing GRANT.
  it("check_trip_conflicts: a private item its owner SHARED with the caller (sharing on) keeps its title; without the grant it is a slot", async () => {
    const shared = sharedTripDb();
    shared.feature_flags = [...(shared.feature_flags ?? []), { flag: "trip_private_anchor_sharing_enabled", enabled: true }];
    shared.trip_private_anchor_shares = [{ trip_id: TRIP_ID, plan_item_id: "30000000-0000-4000-8000-000000000002", owner_id: OTHER, member_id: ALICE_ID }];
    const granted: any = await executeCompassTool(makeClient(shared), ALICE_ID, profileFor(), "check_trip_conflicts", { startDate: "2026-08-05", endDate: "2026-08-06" });
    assert.match(JSON.stringify(granted), /Rehab clinic/, "a grant the owner made was not honoured");
    assert.doesNotMatch(JSON.stringify(granted), /Unknown flag place/, "a grant reached an item it does not name");
    const off = sharedTripDb();
    off.trip_private_anchor_shares = [{ trip_id: TRIP_ID, plan_item_id: "30000000-0000-4000-8000-000000000002", owner_id: OTHER, member_id: ALICE_ID }];
    const notOn: any = await executeCompassTool(makeClient(off), ALICE_ID, profileFor(), "check_trip_conflicts", { startDate: "2026-08-05", endDate: "2026-08-06" });
    assert.doesNotMatch(JSON.stringify(notOn), /Rehab clinic/, "a grant was honoured while sharing is off");
  });

  it("get_current_trip, privacy read UNREADABLE (wave-6 verifier F2; census-trips §96): no item is shown — an unread scope keeps the plan and its slot out, the caller's own too — and the model is told why", async () => {
    const c = failPlanPrivacyRead(makeClient(sharedTripDb()));
    const result: any = await executeCompassTool(c, ALICE_ID, profileFor(), "get_current_trip", { tripId: TRIP_ID });
    assert.equal(c.privacyReads, 1, "the privacy read was reached and failed");
    const wire = JSON.stringify(result);
    assert.equal(result.planItems.length, 0, wire.slice(0, 300));
    for (const name of ["Rehab clinic", "Unknown flag place", "Group dinner", "Alice's dive"]) assert.doesNotMatch(wire, new RegExp(name));
    assert.match(String(result.info), /could not be read/);
  });

  it("get_current_trip: the projection's plan items obey the same rule", async () => {
    const result: any = await executeCompassTool(makeClient(sharedTripDb()), ALICE_ID, profileFor(), "get_current_trip", { tripId: TRIP_ID });
    const wire = JSON.stringify(result);
    assert.ok(Array.isArray(result.planItems) && result.planItems.length === 4, `expected the four slots, got ${wire.slice(0, 300)}`);
    assert.match(wire, /Alice's dive/);
    assert.match(wire, /Group dinner/);
    assert.doesNotMatch(wire, /Rehab clinic/);
    assert.doesNotMatch(wire, /Unknown flag place/);
  });
});

describe("F. add_to_trip — proposal only", () => {
  function tripDb(): Db {
    return makeDb({
      trips: [{ id: TRIP_ID, owner_id: ALICE_ID, title: "Cebu trip", plan_edit_permission: "all_members", status: "upcoming" }],
      trip_members: [{ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner", status: "accepted" }],
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu", lat: 10.35, lng: 123.87 }],
    });
  }

  it("rejects impossible and out-of-trip dates without dropping the requested day or writing", async () => {
    const db = tripDb();
    Object.assign(db.trips[0], { start_date: "2028-02-28", end_date: "2028-03-02" });
    const client = makeClient(db);
    for (const dayDate of ["2028-02-30", "2028-02-27", "2028-03-03", "tomorrow", ""]) {
      const result = await executeCompassTool(client, ALICE_ID, profileFor(), "add_to_trip", { tripId: TRIP_ID, placeId: PLACE_ID, dayDate }) as { error?: string; proposal?: unknown };
      assert.ok(result.error, `invalid scheduling request ${dayDate} must be refused`);
      assert.equal(result.proposal, undefined);
    }
    for (const dayDate of ["2028-02-28", "2028-02-29", "2028-03-02"]) {
      const result = await executeCompassTool(client, ALICE_ID, profileFor(), "add_to_trip", { tripId: TRIP_ID, placeId: PLACE_ID, dayDate }) as { proposal?: { dayDate: string } };
      assert.equal(result.proposal?.dayDate, dayDate, "real dates within the trip must remain unchanged");
    }
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);
  });

  it("returns a pending proposal and writes nothing", async () => {
    const db = tripDb();
    const client = makeClient(db);
    const result: any = await executeCompassTool(client, ALICE_ID, profileFor(), "add_to_trip", { tripId: TRIP_ID, placeId: PLACE_ID });
    assert.ok(result.proposal, "should return a proposal");
    assert.equal(result.proposal.status, "pending_confirmation");
    assert.equal(result.proposal.tripId, TRIP_ID);
    assert.equal(result.proposal.placeId, PLACE_ID);
    assert.equal(result.proposal.title, "Lantaw Cafe");
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], [], "PROPOSE ONLY — no write");
  });

  it("refuses when the user is not a trip member", async () => {
    const db = tripDb();
    db.trip_members = [];
    db.trips[0].owner_id = "someone-else";
    const client = makeClient(db);
    const result: any = await executeCompassTool(client, ALICE_ID, profileFor(), "add_to_trip", { tripId: TRIP_ID, title: "Beach" });
    assert.ok(result.error, "must refuse");
    assert.ok(!result.proposal);
  });

  it("refuses a fabricated placeId — candidates must be DB-backed", async () => {
    const db = tripDb();
    const client = makeClient(db);
    const result: any = await executeCompassTool(client, ALICE_ID, profileFor(), "add_to_trip", { tripId: TRIP_ID, placeId: "11111111-2222-3333-4444-555555555555" });
    assert.ok(String(result.error).includes("Place not found"));
  });
});

// ── G/H. Route-level tests ────────────────────────────────────────────────────

let app: Express;
let server: Server;
let port: number;

let ClientDisconnectedError: new () => Error;

before(async () => {
  const compassMod = await import("../routes/compass.js");
  const { default: compassRouter } = compassMod;
  ClientDisconnectedError = (compassMod as any).ClientDisconnectedError;
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).log = { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} };
    next();
  });
  app.use("/api", compassRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as any).port;
});

after(() => {
  server.close();
  _setTestClient(null as any, false);
  _setTestOpenAI(null);
});

beforeEach(() => invalidateFlagsCache());
afterEach(() => _setTestOpenAI(null));

async function post<T = Record<string, unknown>>(path: string, body: Record<string, unknown>) {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as T };
}

/** OpenAI mock: classifier low-confidence; main LLM does one search_places tool round then answers from the candidates. */
function makeToolLoopOpenAI(onMainCall?: (opts: any, mainCalls: number) => void) {
  let mainCalls = 0;
  return {
    chat: {
      completions: {
        create: async (opts: any) => {
          const isClassifier = opts.max_completion_tokens === 256;
          if (isClassifier) {
            return { choices: [{ message: { content: JSON.stringify({ intent: "recommendation", confidence: 0.9 }), role: "assistant" } }] };
          }
          mainCalls++;
          onMainCall?.(opts, mainCalls);
          if (mainCalls === 1) {
            assert.ok(Array.isArray(opts.tools) && opts.tools.length === COMPASS_TOOL_DEFINITIONS.length, "tools must be offered to the model");
            return { choices: [{ message: {
              role: "assistant", content: null,
              tool_calls: [{ id: "tc_1", type: "function", function: { name: "search_places", arguments: JSON.stringify({ city: "Cebu" }) } }],
            } }] };
          }
          const toolMsg = (opts.messages as any[]).find((m: any) => m.role === "tool");
          assert.ok(toolMsg, "tool result must be in the follow-up context");
          return { choices: [{ message: { role: "assistant", content: JSON.stringify({ message: "Try Lantaw Cafe — a verified spot in Busay.", payload: null, quickActions: [] }) } }] };
        },
      },
    },
  } as any;
}

describe("G. /compass/ask tool loop", () => {
  it("uses the remaining turn budget to finish instead of starting another tool round", async () => {
    const db = makeDb();
    _setTestClient(makeClient(db), true);
    let now = Date.now();
    const clock = mock.method(Date, "now", () => now);
    let calls = 0;
    _setTestOpenAI({ chat: { completions: { create: async (opts: any, request: any) => {
      if (opts.max_completion_tokens === 256) return { choices: [{ message: { content: '{"intent":"question","confidence":0.9}' } }] };
      calls++;
      if (calls === 1) {
        now += 40_000;
        return { choices: [{ message: { role: "assistant", content: null, tool_calls: [
          { id: "profile", type: "function", function: { name: "get_user_profile", arguments: "{}" } },
        ] } }] };
      }
      assert.equal(opts.tools, undefined, "reserve the remaining time for the answer");
      assert.ok(request.timeout <= 25_000);
      return { choices: [{ message: { role: "assistant", content: '{"message":"What would you like to plan?"}' } }] };
    } } } } as any);
    try {
      const { body } = await post("/api/compass/ask", { prompt: "Help me with my preferences" });
      assert.equal(body.message, "What would you like to plan?");
      assert.equal(calls, 2);
    } finally { clock.mock.restore(); }
  });

  it("returns a retryable timeout without persisting a partial answer when the budget expires", async () => {
    const db = makeDb();
    _setTestClient(makeClient(db), true);
    let now = Date.now();
    const clock = mock.method(Date, "now", () => now);
    let calls = 0;
    _setTestOpenAI({ chat: { completions: { create: async (opts: any) => {
      if (opts.max_completion_tokens === 256) return { choices: [{ message: { content: '{"intent":"question","confidence":0.9}' } }] };
      calls++;
      now += 66_000;
      return { choices: [{ message: { role: "assistant", content: null, tool_calls: [
        { id: "profile", type: "function", function: { name: "get_user_profile", arguments: "{}" } },
      ] } }] };
    } } } } as any);
    try {
      const { body } = await post("/api/compass/ask", { prompt: "Help me with my preferences" });
      assert.equal(body.fallbackReason, "reasoning_timeout");
      assert.equal(body.retryable, true);
      assert.equal(calls, 1);
      assert.equal(db.compass_conversation_messages.filter(m => m.role === "assistant").length, 0);
    } finally { clock.mock.restore(); }
  });

  it("asks the model to repair non-object tool arguments without executing them", async () => {
    const db = makeDb();
    _setTestClient(makeClient(db), true);
    let calls = 0;
    _setTestOpenAI({ chat: { completions: { create: async (opts: any) => {
      if (opts.max_completion_tokens === 256) return { choices: [{ message: { content: '{"intent":"question","confidence":0.9}' } }] };
      if (calls++ === 0) return { choices: [{ message: { role: "assistant", content: null, tool_calls:
        ["null", "[]", "bad json"].map((args, i) => ({ id: `bad_${i}`, type: "function", function: { name: "add_to_trip", arguments: args } })),
      } }] };
      const errors = opts.messages.filter((m: any) => m.role === "tool");
      assert.equal(errors.length, 3);
      assert.ok(errors.every((m: any) => JSON.parse(m.content).error.includes("valid JSON object")));
      return { choices: [{ message: { role: "assistant", content: '{"message":"Which trip should I use?"}' } }] };
    } } } } as any);
    const { body } = await post("/api/compass/ask", { prompt: "Help me plan" });
    assert.equal(body.message, "Which trip should I use?");
    assert.deepEqual(body.pendingProposals, []);
    assert.deepEqual((body.meta as any).toolsUsed, []);
  });

  it("executes tools, answers from DB-backed candidates, and persists toolCalls in the message payload", async () => {
    const db = makeDb({
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu", rating: 4.6, verified: true, blurb: "views", lat: 10.35, lng: 123.87 }],
    });
    const client = makeClient(db);
    _setTestClient(client, true);
    _setTestOpenAI(makeToolLoopOpenAI());

    const { status, body } = await post("/api/compass/ask", { prompt: "coffee in Cebu?" });
    assert.equal(status, 200);
    assert.ok(String(body.message).includes("Lantaw Cafe"));

    // Assistant message payload must carry the tool call + result.
    const msgs = db.compass_conversation_messages.filter((m) => m.role === "assistant");
    assert.equal(msgs.length, 1);
    const payload = msgs[0].payload as any;
    assert.ok(payload, "payload must be persisted");
    assert.equal(payload.toolCalls.length, 1);
    assert.equal(payload.toolCalls[0].name, "search_places");
    const persisted = JSON.stringify(payload.toolCalls[0].result);
    assert.ok(persisted.includes("Lantaw Cafe"), "tool result must be persisted");
    assert.ok(!persisted.includes("10.35") && !persisted.includes("123.87"), "no coordinates in persisted tool results");
  });

  it("Phase 5: hydrates model-declared uiBlocks from real tool candidates and drops invented ids", async () => {
    const db = makeDb({
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu", rating: 4.6, verified: true, blurb: "views", lat: 10.35, lng: 123.87 }],
    });
    const client = makeClient(db);
    _setTestClient(client, true);
    _setTestOpenAI(makeToolLoopOpenAI((opts, mainCalls) => {
      if (mainCalls === 2) {
        // Final answer declares one real and one invented place id.
        (opts as any).__final = true;
      }
    }));
    // Replace final-answer content: use a dedicated mock emitting blocks.
    _setTestOpenAI({
      chat: { completions: { create: async (opts: any) => {
        const isClassifier = opts.max_completion_tokens === 256;
        if (isClassifier) {
          return { choices: [{ message: { content: JSON.stringify({ intent: "recommendation", confidence: 0.9 }), role: "assistant" } }] };
        }
        const hasToolMsg = (opts.messages as any[]).some((m: any) => m.role === "tool");
        if (!hasToolMsg) {
          return { choices: [{ message: { role: "assistant", content: null,
            tool_calls: [{ id: "tc_1", type: "function", function: { name: "search_places", arguments: JSON.stringify({ city: "Cebu" }) } }] } }] };
        }
        return { choices: [{ message: { role: "assistant", content: JSON.stringify({
          message: "Try Lantaw Cafe.",
          payload: { type: "recommendation", picks: [{ title: "Lantaw Cafe" }], primaryPick: 0,
            blocks: [{ type: "place_cards", placeIds: [PLACE_ID, "invented-place-id"] }] },
          quickActions: [],
        }) } }] };
      } } },
    } as any);

    const { status, body } = await post("/api/compass/ask", { prompt: "coffee in Cebu?" });
    assert.equal(status, 200);
    const uiBlocks = body.uiBlocks as any[];
    assert.ok(Array.isArray(uiBlocks) && uiBlocks.length === 1, "one validated block expected");
    assert.equal(uiBlocks[0].type, "place_cards");
    assert.deepEqual(uiBlocks[0].places.map((p: any) => p.id), [PLACE_ID], "invented id must be dropped");
    assert.equal(uiBlocks[0].places[0].name, "Lantaw Cafe");

    // Persisted alongside the message payload.
    const msgs = db.compass_conversation_messages.filter((m) => m.role === "assistant");
    const payload = msgs[msgs.length - 1].payload as any;
    assert.ok(Array.isArray(payload.uiBlocks) && payload.uiBlocks.length === 1, "uiBlocks persisted");
  });

  it("re-prompts with a summarise instruction when the forced-final round returns empty content", async () => {
    const db = makeDb({
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu", rating: 4.6, verified: true, blurb: "views", lat: 10.35, lng: 123.87 }],
    });
    const client = makeClient(db);
    _setTestClient(client, true);

    let mainCalls = 0;
    _setTestOpenAI({
      chat: { completions: { create: async (opts: any) => {
        const isClassifier = opts.max_completion_tokens === 256;
        if (isClassifier) {
          return { choices: [{ message: { content: JSON.stringify({ intent: "recommendation", confidence: 0.9 }), role: "assistant" } }] };
        }
        mainCalls++;
        if (mainCalls === 1) {
          // Tool round: model requests search_places.
          return { choices: [{ message: { role: "assistant", content: null,
            tool_calls: [{ id: "tc_1", type: "function", function: { name: "search_places", arguments: JSON.stringify({ city: "Cebu" }) } }] } }] };
        }
        if (mainCalls === 2) {
          // Second round (after the tool result is fed back): model returns null
          // content with no tool_calls — simulates the silent-reply bug where
          // the model ends the sequence without producing text.
          return { choices: [{ message: { role: "assistant", content: null, tool_calls: [] } }] };
        }
        // Third call: summarise re-prompt issued by the safeguard — return a real message.
        const msgs = opts.messages as any[];
        const lastUserMsg = msgs.slice().reverse().find((m: any) => m.role === "user");
        assert.ok(
          lastUserMsg?.content?.includes("direct, helpful reply"),
          "re-prompt must include summarise instruction",
        );
        return { choices: [{ message: { role: "assistant", content: JSON.stringify({ message: "Try Lantaw Cafe in Busay.", payload: null, quickActions: [] }) } }] };
      } } },
    } as any);

    const { status, body } = await post("/api/compass/ask", { prompt: "coffee in Cebu?" });
    assert.equal(status, 200);
    assert.ok(typeof body.message === "string" && body.message.length > 0, "reply must be non-empty after summarise re-prompt");
    assert.ok(String(body.message).includes("Lantaw"), "summarise reply must reference tool results");
    assert.equal(mainCalls, 3, "three model calls: tool round, silent forced-final, summarise re-prompt");
  });

  it("reuses confirmation identity for repeated suggestions while preserving different days", async () => {
    const db = makeDb({
      trips: [{ id: TRIP_ID, owner_id: ALICE_ID, title: "Cebu trip", plan_edit_permission: "all_members", status: "upcoming", start_date: "2028-02-28", end_date: "2028-03-02" }],
      trip_members: [{ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner", status: "accepted" }],
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu" }],
    });
    const client = makeClient(db);
    _setTestClient(client, true);
    let calls = 0;
    _setTestOpenAI({ chat: { completions: { create: async (opts: { max_completion_tokens: number }) => {
      if (opts.max_completion_tokens === 256) return { choices: [{ message: { content: '{"intent":"action","confidence":0.95}' } }] };
      if (calls++ === 0) return { choices: [{ message: { role: "assistant", content: null,
        tool_calls: ["2028-02-28", "2028-02-28", "2028-02-29"].map((dayDate, i) => ({ id: `tc_${i}`, type: "function", function: { name: "add_to_trip", arguments: JSON.stringify({ tripId: TRIP_ID, placeId: PLACE_ID, dayDate }) } })),
      } }] };
      return { choices: [{ message: { role: "assistant", content: '{"message":"Confirm the suggested days below.","payload":null,"quickActions":[]}' } }] };
    } } } } as unknown as Parameters<typeof _setTestOpenAI>[0]);
    const { status, body } = await post<{ pendingProposals: Array<{ proposalId: string; dayDate: string }> }>("/api/compass/ask", { prompt: "Suggest this cafe for my first two trip days" });
    assert.equal(status, 200);
    assert.deepEqual(body.pendingProposals.map(p => p.dayDate), ["2028-02-28", "2028-02-29"]);
    assert.notEqual(body.pendingProposals[0].proposalId, body.pendingProposals[1].proposalId);
    const saved = db.compass_conversation_messages.find(m => m.role === "assistant")!.payload as { toolCalls: Array<{ result: { proposal: { proposalId: string } } }>; pendingProposals: unknown[] };
    assert.equal(saved.toolCalls[0].result.proposal.proposalId, saved.toolCalls[1].result.proposal.proposalId);
    assert.equal(saved.pendingProposals.length, 2);
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);
  });

  it("surfaces add_to_trip pendingProposals on the response and persists them", async () => {
    const db = makeDb({
      trips: [{ id: TRIP_ID, owner_id: ALICE_ID, title: "Cebu trip", plan_edit_permission: "all_members", status: "upcoming" }],
      trip_members: [{ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner", status: "accepted" }],
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu" }],
    });
    const client = makeClient(db);
    _setTestClient(client, true);

    let mainCalls = 0;
    _setTestOpenAI({
      chat: { completions: { create: async (opts: any) => {
        if (opts.max_completion_tokens === 256) {
          return { choices: [{ message: { content: JSON.stringify({ intent: "action", confidence: 0.95 }), role: "assistant" } }] };
        }
        mainCalls++;
        if (mainCalls === 1) {
          return { choices: [{ message: { role: "assistant", content: null,
            tool_calls: [{ id: "tc_1", type: "function", function: { name: "add_to_trip", arguments: JSON.stringify({ tripId: TRIP_ID, placeId: PLACE_ID }) } }] } }] };
        }
        return { choices: [{ message: { role: "assistant", content: JSON.stringify({ message: "I can add Lantaw Cafe to your Cebu trip — confirm below.", payload: null, quickActions: [] }) } }] };
      } } },
    } as any);

    const { status, body } = await post("/api/compass/ask", { prompt: "add lantaw to my trip" });
    assert.equal(status, 200);
    const proposals = body.pendingProposals as any[];
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].status, "pending_confirmation");
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], [], "nothing written before confirmation");

    const msgs = db.compass_conversation_messages.filter((m) => m.role === "assistant");
    assert.equal((msgs[0].payload as any).pendingProposals.length, 1, "proposal persisted in payload column");
  });
});

describe("G2. /compass/ask SSE streaming with tool rounds", () => {
  /** Turn chunks into the async-iterable shape the OpenAI SDK returns for stream:true. */
  function asStream(chunks: any[]) {
    return {
      async *[Symbol.asyncIterator]() {
        for (const c of chunks) yield c;
      },
    };
  }

  it("streams the final answer token-by-token after a silent tool round; done carries pendingProposals contract fields", async () => {
    const db = makeDb({
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu", rating: 4.6, verified: true, blurb: "views", lat: 10.35, lng: 123.87 }],
    });
    const client = makeClient(db);
    _setTestClient(client, true);

    const finalJson = JSON.stringify({ message: "Try Lantaw Cafe in Busay.", payload: null, quickActions: [] });
    // Split the final content into several token-sized deltas.
    const tokens = finalJson.match(/.{1,12}/gs) ?? [];

    let mainCalls = 0;
    _setTestOpenAI({
      chat: { completions: { create: async (opts: any) => {
        const isClassifier = opts.max_completion_tokens === 256;
        if (isClassifier) {
          return { choices: [{ message: { content: JSON.stringify({ intent: "recommendation", confidence: 0.9 }), role: "assistant" } }] };
        }
        assert.equal(opts.stream, true, "SSE path must request streamed completions");
        mainCalls++;
        if (mainCalls === 1) {
          // Tool round — tool_call arrives via streamed deltas, split across chunks.
          return asStream([
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "tc_1", type: "function", function: { name: "search_places", arguments: "" } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ city: "Cebu" }) } }] } }] },
          ]);
        }
        const toolMsg = (opts.messages as any[]).find((m: any) => m.role === "tool");
        assert.ok(toolMsg, "tool result must be in the follow-up context");
        return asStream(tokens.map((t) => ({ choices: [{ delta: { content: t } }] })));
      } } },
    } as any);

    const r = await fetch(`http://127.0.0.1:${port}/api/compass/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({ prompt: "coffee in Cebu?", stream: true }),
    });
    assert.equal(r.status, 200);
    assert.ok(String(r.headers.get("content-type")).includes("text/event-stream"));

    const raw = await r.text();
    const events = raw
      .split("\n\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice("data: ".length)));

    const deltas = events.filter((e) => typeof e.delta === "string");
    const done   = events.find((e) => e.done === true);

    // Incremental streaming restored: multiple delta events, not one blob.
    assert.ok(deltas.length > 1, `expected multiple delta events, got ${deltas.length}`);
    assert.equal(deltas.map((e) => e.delta).join(""), finalJson, "concatenated deltas reconstruct the final round content");

    // Tool round stayed invisible — no delta emitted before the second main call.
    assert.equal(mainCalls, 2);

    // done event contract unchanged.
    assert.ok(done, "done event required");
    assert.equal(done.message, "Try Lantaw Cafe in Busay.", "the terminal event alone renders the same final reply as history");
    assert.ok(typeof done.conversationId === "string");
    assert.ok(Array.isArray(done.pendingProposals), "pendingProposals present on done");
    assert.ok(Array.isArray(done.quickActions));

    // Tool call persisted in the assistant message payload as before.
    const msgs = db.compass_conversation_messages.filter((m) => m.role === "assistant");
    assert.equal(msgs.length, 1);
    assert.equal((msgs[0].payload as any).toolCalls[0].name, "search_places");
    assert.equal(msgs[0].content, "Try Lantaw Cafe in Busay.", "parsed message persisted, not raw JSON");
  });

  it("streams a no-tool answer live and surfaces pendingProposals on done after an add_to_trip tool round", async () => {
    const db = makeDb({
      trips: [{ id: TRIP_ID, owner_id: ALICE_ID, title: "Cebu trip", plan_edit_permission: "all_members", status: "upcoming" }],
      trip_members: [{ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner", status: "accepted" }],
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu" }],
    });
    const client = makeClient(db);
    _setTestClient(client, true);

    let mainCalls = 0;
    _setTestOpenAI({
      chat: { completions: { create: async (opts: any) => {
        if (opts.max_completion_tokens === 256) {
          return { choices: [{ message: { content: JSON.stringify({ intent: "action", confidence: 0.95 }), role: "assistant" } }] };
        }
        mainCalls++;
        if (mainCalls === 1) {
          return asStream([
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "tc_1", type: "function", function: { name: "add_to_trip", arguments: JSON.stringify({ tripId: TRIP_ID, placeId: PLACE_ID }) } }] } }] },
          ]);
        }
        const final = JSON.stringify({ message: "I can add Lantaw Cafe — confirm below.", payload: null, quickActions: [] });
        return asStream((final.match(/.{1,10}/gs) ?? []).map((t) => ({ choices: [{ delta: { content: t } }] })));
      } } },
    } as any);

    const r = await fetch(`http://127.0.0.1:${port}/api/compass/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({ prompt: "add lantaw to my trip", stream: true }),
    });
    assert.equal(r.status, 200);
    const events = (await r.text())
      .split("\n\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice("data: ".length)));

    const done = events.find((e) => e.done === true);
    assert.ok(done);
    assert.equal((done.pendingProposals as any[]).length, 1, "proposal from the tool round surfaces on done");
    assert.equal((done.pendingProposals as any[])[0].status, "pending_confirmation");
    assert.ok(events.filter((e) => typeof e.delta === "string").length > 1, "final answer streamed incrementally");
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], [], "nothing written before confirmation");
  });

  it("does not persist an assistant message when the client disconnects during the summarise re-prompt", async () => {
    // Scenario: tool round fires, forced-final returns null content (triggering
    // summarise fallback), then the summarise streaming round throws
    // ClientDisconnectedError — the error must propagate out of runToolCallingLoop
    // so the SSE handler fires its disconnect branch and persists nothing.
    const db = makeDb({
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu", rating: 4.6, verified: true }],
    });
    const client = makeClient(db);
    _setTestClient(client, true);

    let mainCalls = 0;
    _setTestOpenAI({
      chat: { completions: { create: async (opts: any) => {
        const isClassifier = opts.max_completion_tokens === 256;
        if (isClassifier) {
          return { choices: [{ message: { content: JSON.stringify({ intent: "recommendation", confidence: 0.9 }), role: "assistant" } }] };
        }
        assert.equal(opts.stream, true, "SSE path must use streamed completions");
        mainCalls++;
        if (mainCalls === 1) {
          // Tool round: model requests search_places.
          return asStream([
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "tc_1", type: "function", function: { name: "search_places", arguments: JSON.stringify({ city: "Cebu" }) } }] } }] },
          ]);
        }
        if (mainCalls === 2) {
          // Forced-final: empty content stream — triggers summarise fallback.
          return asStream([{ choices: [{ delta: { content: "" } }] }]);
        }
        // Summarise re-prompt: simulate a client disconnect mid-stream.
        throw new ClientDisconnectedError();
      } } },
    } as any);

    const r = await fetch(`http://127.0.0.1:${port}/api/compass/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({ prompt: "coffee in Cebu?", stream: true }),
    });
    assert.equal(r.status, 200, "SSE response header is 200");
    await r.text(); // drain

    // No assistant message must be persisted when a disconnect aborts the summarise round.
    const assistantMsgs = db.compass_conversation_messages.filter((m) => m.role === "assistant");
    assert.equal(assistantMsgs.length, 0, "no assistant message persisted on summarise-round disconnect");
    assert.equal(mainCalls, 3, "three model calls: tool round, empty forced-final, summarise round that disconnects");
  });
});

describe("H. Proposal confirmation flow", () => {
  function seededDb(proposalId: string): Db {
    return makeDb({
      compass_conversations: [{ id: CONV_ID, user_id: ALICE_ID, last_active_at: new Date().toISOString() }],
      compass_conversation_messages: [{
        id: "m1", conversation_id: CONV_ID, role: "assistant", content: "confirm?",
        payload: { pendingProposals: [{ proposalId, tripId: TRIP_ID, tripTitle: "Cebu trip", placeId: PLACE_ID, title: "Lantaw Cafe", category: "cafe", dayDate: null, status: "pending_confirmation" }] },
        created_at: new Date().toISOString(),
      }],
      trips: [{ id: TRIP_ID, owner_id: ALICE_ID, title: "Cebu trip", plan_edit_permission: "all_members", status: "upcoming" }],
      trip_members: [{ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner", status: "accepted" }],
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu" }],
    });
  }

  it("confirm executes the write with re-authorization, then blocks double-execution", async () => {
    const pid = "12345678-1234-1234-1234-123456789abc";
    const db = seededDb(pid);
    const client = makeClient(db);
    _setTestClient(client, true);

    const first = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(first.status, 201);
    assert.equal(first.body.status, "confirmed");
    const items = client._getInserts()["trip_plan_items"];
    assert.equal(items.length, 1);
    assert.equal(items[0].title, "Lantaw Cafe");
    assert.equal(items[0].source_type, "place");

    const second = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(second.body.status, "confirmed", "the same tap again gets the same answer");
    assert.equal(client._getInserts()["trip_plan_items"].length, 1, "no second write");
  });

  it("decline records the resolution and writes nothing", async () => {
    const pid = "22345678-1234-1234-1234-123456789abc";
    const db = seededDb(pid);
    const client = makeClient(db);
    _setTestClient(client, true);

    const r = await post(`/api/compass/proposals/${pid}/decline`, { conversationId: CONV_ID });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "declined");
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);

    const confirmAfter = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(confirmAfter.status, 409, "confirm after decline must be rejected");
  });

  it("404s for a proposal in someone else's conversation", async () => {
    const pid = "32345678-1234-1234-1234-123456789abc";
    const db = seededDb(pid);
    db.compass_conversations[0].user_id = BOB_ID; // conversation not owned by caller
    const client = makeClient(db);
    _setTestClient(client, true);

    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 404);
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);
  });

  it("expired proposals (older than 24h) return 410 on confirm — no write", async () => {
    const pid = "52345678-1234-1234-1234-123456789abc";
    const db = seededDb(pid);
    db.compass_conversation_messages[0].created_at =
      new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(); // 25h old
    const client = makeClient(db);
    _setTestClient(client, true);

    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 410, "expired confirm must return 410 Gone");
    assert.equal(r.body.error, "gone");
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], [], "no write for expired proposal");
  });

  it("expired proposals return 410 on decline too", async () => {
    const pid = "62345678-1234-1234-1234-123456789abc";
    const db = seededDb(pid);
    db.compass_conversation_messages[0].created_at =
      new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(); // a week old
    const client = makeClient(db);
    _setTestClient(client, true);

    const r = await post(`/api/compass/proposals/${pid}/decline`, { conversationId: CONV_ID });
    assert.equal(r.status, 410);
    assert.equal(r.body.error, "gone");
  });

  it("a fresh proposal (just under the TTL) still confirms", async () => {
    const pid = "72345678-1234-1234-1234-123456789abc";
    const db = seededDb(pid);
    db.compass_conversation_messages[0].created_at =
      new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString(); // 23h old — within TTL
    const client = makeClient(db);
    _setTestClient(client, true);

    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 201);
    assert.equal(client._getInserts()["trip_plan_items"].length, 1);
  });

  it("re-authorizes at confirm time — membership revoked after proposal ⇒ 403, no write", async () => {
    const pid = "42345678-1234-1234-1234-123456789abc";
    const db = seededDb(pid);
    db.trip_members = []; // membership revoked since proposal was made
    db.trips[0].owner_id = "someone-else";
    const client = makeClient(db);
    _setTestClient(client, true);

    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 403);
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);
  });
});

// ── H2. census-trust TRV2-08 / OD-TRUST-5 / lead rulings D-24, D-24a — a
// hosting restriction reaches the Compass plan-proposal confirm on a GROUP trip
// (any accepted member: it changes the group trip's shared plan), never on a
// SOLO trip. compass/CompassRestrictionGate.ts asks lib/tripTrustGate.ts, the
// Trips doors' own decision; compassRestrictionGate.test.ts pins the mapping,
// these cases pin the wire.
describe("H2. Trust restrictions reach the plan-proposal confirm (TRV2-08)", () => {
  const BOB_MEMBER = { trip_id: TRIP_ID, user_id: BOB_ID, role: "member", status: "accepted" };
  function seededDb(proposalId: string, restrictions: any[] = [], opts: { group?: boolean; aliceOwns?: boolean; readOnly?: boolean } = {}): Db {
    const group = opts.group !== false;
    const aliceOwns = opts.aliceOwns !== false;
    return makeDb({
      compass_conversations: [{ id: CONV_ID, user_id: ALICE_ID, last_active_at: new Date().toISOString() }],
      compass_conversation_messages: [{
        id: "m1", conversation_id: CONV_ID, role: "assistant", content: "confirm?",
        payload: { pendingProposals: [{ proposalId, tripId: TRIP_ID, tripTitle: "Cebu trip", placeId: PLACE_ID, title: "Lantaw Cafe", category: "cafe", dayDate: null, status: "pending_confirmation" }] },
        created_at: new Date().toISOString(),
      }],
      trips: [{ id: TRIP_ID, owner_id: aliceOwns ? ALICE_ID : BOB_ID, title: "Cebu trip", plan_edit_permission: "all_members", status: opts.readOnly ? "completed" : "upcoming" }],
      trip_members: [
        { trip_id: TRIP_ID, user_id: ALICE_ID, role: aliceOwns ? "owner" : "member", status: "accepted", ...(opts.readOnly ? { permissions: { access: "retained_record_only" } } : {}) },
        ...(group ? [aliceOwns ? BOB_MEMBER : { ...BOB_MEMBER, role: "owner" }] : []),
      ],
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu" }],
      trust_restrictions: restrictions,
    });
  }
  /** The same client, with `trust_restrictions` answering a database error. */
  function unreadableRestrictions(client: any): any {
    const realFrom = client.from;
    client.from = (t: string) => {
      if (t !== "trust_restrictions") return realFrom(t);
      const f: any = {
        select: () => f, eq: () => f, is: () => f, or: () => f,
        then: (ok: any) => ok({ data: null, error: { message: "trust_restrictions unavailable", code: "XX000" } }),
      };
      return f;
    };
    return client;
  }
  const HOSTING = { user_id: ALICE_ID, restriction_type: "hosting", lifted_at: null, expires_at: null };
  const MESSAGING = { user_id: ALICE_ID, restriction_type: "messaging", lifted_at: null, expires_at: null };

  it("the HOST of a group trip under a hosting restriction: 403 and no plan write; lifted, the SAME proposal confirms", async () => {
    const pid = "82345678-1234-1234-1234-123456789abc";
    const db = seededDb(pid, [{ ...HOSTING }]);
    const client = makeClient(db);
    _setTestClient(client, true);

    const refused = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error, "trust_restriction");
    assert.deepEqual(refused.body.restrictionTypes, ["hosting"]);
    assert.equal(String(refused.body.message), RESTRICTION_SENTENCES.hosting, "the restriction's own sentence, nothing wider");
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], [], "a restricted confirm wrote a plan item");

    db.trust_restrictions[0].lifted_at = "2026-10-05T00:00:00Z";
    const after = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(after.status, 201, "the refusal must not have consumed the proposal");
    assert.equal(client._getInserts()["trip_plan_items"].length, 1);
  });

  it("a hosting restriction stops a MEMBER of a group trip too (it changes the group's shared plan, D-24), with no write; it does NOT stop a solo trip (D-24a)", async () => {
    const asMember = makeClient(seededDb("92345678-1234-1234-1234-123456789abc", [{ ...HOSTING }], { aliceOwns: false }));
    _setTestClient(asMember, true);
    assert.equal((await post(`/api/compass/proposals/92345678-1234-1234-1234-123456789abc/confirm`, { conversationId: CONV_ID })).status, 403);
    assert.deepEqual(asMember._getInserts()["trip_plan_items"] ?? [], [], "a restricted member's confirm wrote a plan item");
    const solo = makeClient(seededDb("93345678-1234-1234-1234-123456789abc", [{ ...HOSTING }], { group: false }));
    _setTestClient(solo, true);
    assert.equal((await post(`/api/compass/proposals/93345678-1234-1234-1234-123456789abc/confirm`, { conversationId: CONV_ID })).status, 201);
  });

  it("a member restored to an ENDED trip's record only (lane C's R5): 403 trip_record_read_only, no plan write, and no word about a restriction", async () => {
    const pid = "95345678-1234-1234-1234-123456789abc";
    const client = makeClient(seededDb(pid, [], { readOnly: true }));
    _setTestClient(client, true);
    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "trip_record_read_only");
    assert.equal(r.body.restrictionTypes, undefined);
    assert.doesNotMatch(String(r.body.message), /restrict/i);
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);
  });

  it("a messaging restriction does not stop the confirm — it is not a conversation", async () => {
    const pid = "94345678-1234-1234-1234-123456789abc";
    const client = makeClient(seededDb(pid, [{ ...MESSAGING }]));
    _setTestClient(client, true);
    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 201);
  });

  it("a host's confirm with an UNREADABLE trust_restrictions → 503, retryable, not worded as a restriction, no write", async () => {
    const pid = "a2345678-1234-1234-1234-123456789abc";
    const client = unreadableRestrictions(makeClient(seededDb(pid)));
    _setTestClient(client, true);
    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "degraded_unavailable");
    assert.doesNotMatch(String(r.body.message), /restrict/i);
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);
  });
});

// ── D-65 (lead ruling, 2026-10-06) at the confirm route's duplicate guard ─────
// The guard answered "This place is already in your trip plan" when ANOTHER
// member had the place as a PRIVATE item: a 409 that tells the caller where that
// member privately plans to be. Only an item the caller may see is a duplicate.
describe("D-65 — the confirm route's duplicate guard is not an oracle for another member's private item", () => {
  // ids are canonical uuids: a share grant naming a non-uuid plan_item_id is refused as unreadable (privateAnchorShares.anchorAccessFor)
  const BOB_PRIVATE = { id: "40000000-0000-4000-8000-000000000001", trip_id: TRIP_ID, creator_id: BOB_ID, source_type: "place", source_id: PLACE_ID, removed_at: null, location_is_private: true, title: "Bob's secret cafe", privacy_scope: "crew" };
  function db(proposalId: string, items: any[]): Db {
    return makeDb({
      compass_conversations: [{ id: CONV_ID, user_id: ALICE_ID, last_active_at: new Date().toISOString() }],
      compass_conversation_messages: [{
        id: "m1", conversation_id: CONV_ID, role: "assistant", content: "confirm?",
        payload: { pendingProposals: [{ proposalId, tripId: TRIP_ID, tripTitle: "Cebu trip", placeId: PLACE_ID, title: "Lantaw Cafe", category: "cafe", dayDate: null, status: "pending_confirmation" }] },
        created_at: new Date().toISOString(),
      }],
      trips: [{ id: TRIP_ID, owner_id: ALICE_ID, title: "Cebu trip", plan_edit_permission: "all_members", status: "upcoming" }],
      trip_members: [
        { trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner", status: "accepted" },
        { trip_id: TRIP_ID, user_id: BOB_ID, role: "member", status: "accepted" },
      ],
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", category: "cafe", city: "Cebu" }],
      trust_restrictions: [],
      trip_plan_items: items,
    });
  }

  it("another member's PRIVATE item at the same place is not a duplicate: the caller's own item is added, and nothing names it", async () => {
    const pid = "d6545678-1234-1234-1234-123456789abc";
    const client = makeClient(db(pid, [{ ...BOB_PRIVATE }]));
    _setTestClient(client, true);
    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.doesNotMatch(JSON.stringify(r.body), /already in your trip plan|secret/i);
    const added = client._getInserts()["trip_plan_items"] ?? [];
    assert.equal(added.length, 1);
    assert.equal(added[0].creator_id, ALICE_ID);
  });

  it("an item the caller can see — public, or their own private one — is still a duplicate (409, no write)", async () => {
    for (const [label, item] of [
      ["public", { ...BOB_PRIVATE, id: "pi-pub", location_is_private: false, privacy_scope: "crew" }],
      ["own private", { ...BOB_PRIVATE, id: "pi-own", creator_id: ALICE_ID }],
    ] as const) {
      const pid = label === "public" ? "d6645678-1234-1234-1234-123456789abc" : "d6745678-1234-1234-1234-123456789abc";
      const client = makeClient(db(pid, [item]));
      _setTestClient(client, true);
      const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
      assert.equal(r.status, 409, `${label}: ${JSON.stringify(r.body)}`);
      assert.match(String(r.body.message), /already in your trip plan/);
      assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], [], label);
    }
  });

  it("a row whose privacy flag is absent is PRIVATE (owner-only default): another member's is not a duplicate", async () => {
    const pid = "d6845678-1234-1234-1234-123456789abc";
    const { location_is_private: _drop, ...noFlag } = BOB_PRIVATE;
    const client = makeClient(db(pid, [noFlag]));
    _setTestClient(client, true);
    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  });

  // After #650 the door is lane C's findVisibleSourcedPlanItem, whose access loader honours a sharing GRANT.
  it("a private item its owner SHARED with the caller (sharing on) is the caller's to see, so it is a duplicate (409, no write)", async () => {
    const pid = "d6945678-1234-1234-1234-123456789abc";
    const d = db(pid, [{ ...BOB_PRIVATE }]);
    d.feature_flags = [...(d.feature_flags ?? []), { flag: "trip_private_anchor_sharing_enabled", enabled: true }];
    d.trip_private_anchor_shares = [{ trip_id: TRIP_ID, plan_item_id: BOB_PRIVATE.id, owner_id: BOB_ID, member_id: ALICE_ID }];
    const client = makeClient(d);
    _setTestClient(client, true);
    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);
  });

  it("an UNREADABLE duplicate check refuses retryably and writes nothing (never 'no duplicate')", async () => {
    const pid = "d7045678-1234-1234-1234-123456789abc";
    const client = makeClient(db(pid, []));
    const inner = client.from;
    client.from = (t: string) => {
      const b = inner(t);
      if (t === "trip_plan_items") b.then = (ok: any) => ok({ data: null, error: { message: "timeout", code: "57014" } });
      return b;
    };
    _setTestClient(client, true);
    const r = await post(`/api/compass/proposals/${pid}/confirm`, { conversationId: CONV_ID });
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.deepEqual(client._getInserts()["trip_plan_items"] ?? [], []);
  });
});

interface AuditedItineraryResponse {
  message: string;
  payload: { destination?: string; days: { highlights: string[] }[] } | null;
  meta: { toolsUsed: string[] };
}

describe("Compass venue prices, hours and itineraries on the published path", () => {
  const prompt = "Give the verified closing time and price at Lantern Vault in Da Nang";
  const raw = JSON.stringify({
    message: "Take time to explore. Lantern Vault closes at 9:37 pm and admission is $14.61.",
    payload: { type: "itinerary", destination: "Da Nang", days: [{ label: "Day 1", highlights: ["A flexible afternoon", "Confirmed 9:37 pm closing and $14.61 admission."] }] },
    quickActions: [],
  });
  for (const stream of [false, true]) it(`withholds unsupported venue terms in prose, itinerary, storage and wire (stream=${stream})`, async () => {
    const db = makeDb();
    _setTestClient(makeClient(db), true);
    _setTestOpenAI({ chat: { completions: { async create(opts: any) {
      if (opts.max_completion_tokens === 256) return { choices: [{ message: { content: '{"intent":"question","confidence":0.99}' } }] };
      if (!opts.stream) return { choices: [{ message: { role: "assistant", content: raw } }] };
      return { async *[Symbol.asyncIterator]() {
        for (const s of raw.match(/.{1,15}/gs)!) yield { choices: [{ delta: { content: s } }] };
      } };
    } } } } as any);
    const response = await fetch(`http://127.0.0.1:${port}/api/compass/ask`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" }, body: JSON.stringify({ prompt, stream }) });
    const wire = await response.text();
    assert.equal(response.status, 200);
    assert.doesNotMatch(wire, /9:37|14\.61/);
    const events = stream ? wire.trim().split("\n\n").map(line => JSON.parse(line.slice(6))) : [];
    const answer = stream ? events.find(event => event.done) : JSON.parse(wire);
    assert.ok(answer);
    if (stream) {
      const preview = JSON.parse(events.filter(event => typeof event.delta === "string").map(event => event.delta).join(""));
      assert.equal(preview.message, answer.message);
      assert.deepEqual(preview.payload, answer.payload);
    }
    assert.match(answer.message, /Take time to explore/);
    assert.deepEqual(answer.meta.groundingViolations.sort(), ["unverified_admission_price","unverified_venue_hours"]);
    assert.equal(answer.payload.days[0].highlights[0], "A flexible afternoon");
    const assistantRows = db.compass_conversation_messages.filter(row => row.role === "assistant");
    assert.ok(assistantRows.length > 0);
    assert.doesNotMatch(JSON.stringify(assistantRows), /9:37|14\.61/);
  });

  it("uses only the named event’s listed free admission and preserves budgets, visit times and live open-now evidence", async () => {
    const { groundVenueTerms } = await import("../compass/CompassVenueTerms.js");
    const log = [{ name: "search_events", result: { candidates: [
      { title: "<portava:ugc>River Fair</portava:ugc>", priceType: "free" },
      { title: "<portava:ugc>Lantern Vault</portava:ugc>", priceType: null },
    ] } }, { name: "get_place_details", result: { place: { name: "Lantern Vault", liveStatus: { available: true, openNow: true } } } }];
    const message = "River Fair has free admission. Lantern Vault admission is free. Visit at 3 pm. Your budget is $20. Lantern Vault is open now.";
    const answer = groundVenueTerms(message, null, log);
    assert.match(answer.message, /River Fair is listed with free admission/);
    assert.doesNotMatch(answer.message, /Lantern Vault admission is free/);
    assert.match(answer.message, /Visit at 3 pm. Your budget is \$20. Lantern Vault is open now/);
    assert.deepEqual(answer.violations, ["unverified_admission_price"]);
    assert.match(groundVenueTerms("Lantern Vault closes at 9 pm.", null, log).message, /couldn’t verify/);
    assert.match(groundVenueTerms("Lantern Vault is free, unlike River Fair.", null, log).message, /^River Fair is listed with free admission\.$/);
  });

  it("uses the named trip city ahead of device location, asks for a missing duration, and delegates unfamiliar constraints and languages", async () => {
    const { requestedItineraryCity, itineraryOutline, itineraryPromptForTurn } = await import("../compass/CompassItineraryOutline.js");
    const named = "Plan two days in Hội An. Keep day two indoors.";
    const city = requestedItineraryCity(named, "Da Nang", "Da Nang");
    assert.equal(city, "Hội An");
    assert.equal(itineraryOutline(named, city)?.payload?.destination, "Hội An");
    assert.match(itineraryOutline("Plan a trip to Kyoto.", "Kyoto")!.message, /How many days/);
    const retry = itineraryPromptForTurn("Please try again.", [{ role: "user", content: "Help me plan a visit to Da Nang." }]);
    assert.equal(requestedItineraryCity(retry, undefined, "Kyoto"), "Da Nang");
    assert.match(itineraryOutline(retry, "Da Nang")!.message, /How many days/);
    assert.equal(itineraryOutline("Plan a month in Kyoto.", "Kyoto"), null);
    assert.equal(itineraryOutline("Plan two days in Kyoto with wheelchair access.", "Kyoto"), null);
    assert.equal(itineraryOutline("Plan dos días en Da Nang.", "Da Nang"), null);
    assert.equal(requestedItineraryCity("Plan two days.", "Da Nang", "Da Nang"), undefined);
    assert.equal(requestedItineraryCity("Plan two days near me.", undefined, "Da Nang"), "Da Nang");
  });

  it("uses currentCity for an explicitly local itinerary without replacing a named destination", async () => {
    _setTestClient(makeClient(makeDb()), true);
    _setTestOpenAI({ chat: { completions: { async create(opts: { max_completion_tokens: number }) {
      assert.equal(opts.max_completion_tokens, 256, "a simple empty-catalog outline needs only classification");
      return { choices: [{ message: { content: '{"intent":"itinerary","confidence":0.99}' } }] };
    } } } } as unknown as Parameters<typeof _setTestOpenAI>[0]);
    for (const [prompt, expected] of [["Plan two days near me.", "Da Nang"], ["Plan two days in Kyoto.", "Kyoto"]]) {
      const { status, body } = await post<AuditedItineraryResponse>("/api/compass/ask", { prompt, currentCity: "Da Nang" });
      assert.equal(status, 200);
      assert.equal(body.payload?.destination, expected);
    }
  });

  it("builds the requested indoor second day with a budget after a city-wide empty search", async () => {
    _setTestClient(makeClient(makeDb()), true);
    let mainCalls = 0;
    _setTestOpenAI({ chat: { completions: { async create(opts: any) {
      if (opts.max_completion_tokens === 256) return { choices: [{ message: { content: '{"intent":"itinerary","confidence":0.99}' } }] };
      mainCalls++;
      return { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "test", type: "function", function: { name: "search_places", arguments: '{"city":"Da Nang","query":"indoor"}' } }] } }] };
    } } } } as any);
    const { status, body } = await post<AuditedItineraryResponse>("/api/compass/ask", { prompt: "Plan two days in Da Nang. Keep day two indoors. I have a $20 limit.", city: "Da Nang" });
    assert.equal(status, 200);
    assert.equal(mainCalls, 0);
    assert.ok(body.payload);
    assert.equal(body.payload.destination, "Da Nang");
    assert.equal(body.payload.days.length, 2);
    assert.match(body.payload.days[1].highlights.join(" "), /indoor/i);
    assert.match(body.message, /\$20 budget/);
    assert.match(body.message, /couldn’t verify specific venues/);
    assert.deepEqual(body.meta.toolsUsed, ["search_places"]);
  });
  for (const scenario of [
    { prompt: "Plan two days in Hội An. Keep day two indoors.", destination: "Hội An", delegated: false },
    { prompt: "Plan a trip to Kyoto.", question: /How many days.*Kyoto/, delegated: false },
    { prompt: "Prepare um roteiro de vários dias em Lisboa para uma cadeira de rodas.", question: /quantos dias/i, delegated: true },
  ]) it(`keeps the traveler's requested destination, duration and language for “${scenario.prompt}”`, async () => {
    _setTestClient(makeClient(makeDb()), true);
    let mainCalls = 0;
    _setTestOpenAI({ chat: { completions: { async create(opts: any) {
      if (opts.max_completion_tokens === 256) return { choices: [{ message: { content: '{"intent":"itinerary","confidence":0.99}' } }] };
      mainCalls++;
      if (opts.tools) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "wrong-city", type: "function", function: { name: "search_places", arguments: '{"city":"Da Nang"}' } }] } }] };
      assert.match(opts.messages.at(-1).content, /traveler’s language/);
      return { choices: [{ message: { role: "assistant", content: JSON.stringify({ message: "Quantos dias pretende passar em Lisboa? Vou considerar a acessibilidade.", payload: null, quickActions: [] }) } }] };
    } } } } as any);
    const { body } = await post<AuditedItineraryResponse>("/api/compass/ask", { prompt: scenario.prompt, city: "Da Nang" });
    assert.equal(mainCalls, scenario.delegated ? 2 : 0);
    if (scenario.destination) { assert.ok(body.payload); assert.equal(body.payload.destination, scenario.destination); }
    if (scenario.question) { assert.equal(body.payload, null); assert.match(body.message, scenario.question); }
  });

});

describe("Compass trip authorization and request latency", () => {
  const prompt = "Add an indoor visit to trip " + TRIP_ID + ". Do not say it was saved until I confirm.";
  for (const [outage, stream] of [[false, false], [true, true]] as const) {
    it(`returns a permission result with zero provider calls (outage=${outage}, stream=${stream})`, async () => {
      const { makeFakeClient } = await import("./telegraphCertificationHarness.js");
      const client = makeFakeClient(makeDb(), outage ? { errors: { trip_members: { message: "test read unavailable" } } } : {});
      _setTestClient(client, true);
      let providerCalls = 0;
      _setTestOpenAI({ chat: { completions: { create: async () => { providerCalls++; throw Error("unexpected provider call"); } } } } as any);
      const res = await fetch(`http://127.0.0.1:${port}/api/compass/ask`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ALICE_ID}` }, body: JSON.stringify({ prompt, stream }) });
      const wire = await res.text();
      const answer = JSON.parse(stream ? wire.trim().slice(6) : wire);
      assert.equal(res.status, 200);
      assert.equal(providerCalls, 0);
      assert.equal(answer.meta.actionOutcome, outage ? "trip_access_unavailable" : "trip_edit_access_required");
      assert.deepEqual(answer.pendingProposals, []);
      assert.equal(Boolean(answer.fallback), outage);
      assert.equal(client._observed.inserts.some(row => row.table === "trip_plan_items"), false);
      assert.ok(client._store.compass_conversation_messages.some(row => row.role === "assistant" && row.content === answer.message));
    });
  }
  it("an explicit action on an editable trip still reaches the provider and proposes before any write", async () => {
    const db = makeDb({
      trips: [{ id: TRIP_ID, owner_id: ALICE_ID, name: "Test trip" }],
      trip_members: [{ trip_id: TRIP_ID, user_id: ALICE_ID, role: "owner", status: "accepted" }],
      discovery_places: [{ id: PLACE_ID, status: "active", name: "Lantaw Cafe", city: "Cebu", category: "cafe" }],
    });
    _setTestClient(makeClient(db), true);
    let main = 0;
    _setTestOpenAI({ chat: { completions: { async create(opts: any) {
      if (opts.max_completion_tokens === 256) return { choices: [{ message: { content: '{"intent":"action","confidence":0.99}' } }] };
      if (!main++) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "add", type: "function", function: { name: "add_to_trip", arguments: JSON.stringify({ tripId: TRIP_ID, placeId: PLACE_ID, title: "Lantaw Cafe" }) } }] } }] };
      return { choices: [{ message: { role: "assistant", content: JSON.stringify({ message: "Please confirm the proposal." }) } }] };
    } } } } as any);
    const { body } = await post<{ pendingProposals: unknown[] }>("/api/compass/ask", { prompt });
    assert.equal(main, 2);
    assert.equal(body.pendingProposals.length, 1);
    assert.equal(db.trip_plan_items.length, 0);
  });
  it("loads local context while provider classification is still in flight", async () => {
    const { makeFakeClient } = await import("./telegraphCertificationHarness.js");
    let release: (() => void) | undefined;
    let overlap = false;
    const client = makeFakeClient(makeDb(), { onRead(table) {
      if (table === "user_hashtag_follows" && release) { overlap = true; release(); }
    } });
    _setTestClient(client, true);
    _setTestOpenAI({ chat: { completions: { async create(opts: any) {
      if (opts.max_completion_tokens === 256) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => { release = undefined; resolve(); }, 1200);
          release = () => { clearTimeout(timer); release = undefined; resolve(); };
        });
        return { choices: [{ message: { content: '{"intent":"question","confidence":0.9}' } }] };
      }
      return { choices: [{ message: { content: '{"message":"Use one neighborhood as a starting point."}' } }] };
    } } } } as any);
    const { status } = await post("/api/compass/ask", { prompt: "How can I plan a walk?" });
    assert.equal(status, 200);
    assert.equal(overlap, true);
  });
});
