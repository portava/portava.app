/**
 * census-trips §81.3 — a private-anchor grant has effect only while it is
 * still true, and is CLEARED where it stops being true (verifier finding 3,
 * 2026-10-05). Also the client door (migration 3972) by its text.
 *
 * WHAT WAS WRONG at `85bb3c5339`:
 *   - REVOKE went through the grant gate, so a grant on an item later made
 *     public or removed, or made by a creator who had since left the trip,
 *     could not be taken back (403/400) — while it stayed in the table;
 *   - a grant was honoured with no check that its owner or its grantee was
 *     still an accepted member: a removed member's own route plan on the trip
 *     showed the stay they had been granted, and a removed creator's grants
 *     kept showing their place to the crew;
 *   - nothing ever deleted a grant row: not on member removal, not when the
 *     item went public (so it revived when the item went private again), not
 *     when the item was removed;
 *   - the owner's share list answered an unreadable sharing setting as "off".
 *
 * WHAT IS ASSERTED, through the real routes over the certification harness:
 *   R. revoke needs only "you created it, and it is on this trip";
 *   V. read-time validity: owner and grantee must be accepted members, the
 *      grant's owner must be the item's creator, the setting is three-valued;
 *   C. clearing at every API site that ends a grant's truth — member removal
 *      (legacy and kernel), item made public (legacy and kernel; cleared FIRST,
 *      and a failed clearing refuses the change), item removed (PATCH /remove
 *      and DELETE, legacy and kernel) — and a change that keeps the item
 *      private clears nothing;
 *   E. another member's private item is its creator's alone to change (the
 *      owner's decision of 2026-12-24): one answer to every other edit;
 *   M. migration 3972 by its text: the policy's three clauses, qualified
 *      columns, no read of trip_plan_items inside the helper, both triggers
 *      and their events, the rollback that names the hole it reopens.
 *
 * Run:
 *   SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *     node --import tsx/esm --test src/test/tripPrivateAnchorLifecycle.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import express from "express";
import { createClient } from "@supabase/supabase-js";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import tripsRouter from "../routes/trips.js";
import routePlanRouter from "../routes/routePlan.js";
import anchorSharesRouter from "../routes/tripAnchorShares.js";
import { planItemAccessFor, readAcceptedTripMembers, visiblePrivateAnchorLayer } from "../server/trips/privateAnchorShares.js";
import { canSeePlanItemLocation, withholdPrivatePlanItems } from "../domain/trips/policies/privateAnchorAccess.js";
import { makeFakeClient, startRouter, call, type FakeClient, type FakeDbOptions, type RouterHarness } from "./telegraphCertificationHarness.js";

const ORGANIZER = "11111111-0000-4000-8000-000000000001";
const ANA = "22222222-0000-4000-8000-000000000002";
const BEN = "33333333-0000-4000-8000-000000000003";
const CLEO = "44444444-0000-4000-8000-000000000004";
const TRIP = "aaaaaaaa-0000-4000-8000-00000000000a";
const OTHER_TRIP = "aaaaaaaa-0000-4000-8000-00000000000f";
const HOTEL = "bbbbbbbb-0000-4000-8000-00000000000b";
const CLEO_FLAT = "bbbbbbbb-0000-4000-8000-0000000000cf"; // Cleo's own private place, granted to Ben
const SECRET = /Casa Segreta|Rua do Segredo|38\.70417/;

type Rows = Array<Record<string, unknown>>;
type Seed = Record<string, Rows>;

function seed(o: { sharing?: boolean; kernel?: boolean } = {}): Seed {
  const flags: Rows = [];
  if (o.sharing !== false) flags.push({ flag: "trip_private_anchor_sharing_enabled", enabled: true });
  if (o.kernel) flags.push({ flag: "trip_kernel_enabled", enabled: true });
  return {
    feature_flags: flags,
    trips: [{ id: TRIP, owner_id: ORGANIZER, version: 3, title: "Lisbon", status: "active" }],
    trip_members: [ORGANIZER, ANA, BEN, CLEO].map((u) => ({ trip_id: TRIP, user_id: u, role: u === ORGANIZER ? "owner" : "member", status: "accepted" })),
    trip_plan_items: [
      { id: HOTEL, trip_id: TRIP, creator_id: ANA, title: "Casa Segreta", category: "accommodation", status: "planned",
        lat: 38.70417, lng: -9.13853, location_is_private: true, location_name: "Rua do Segredo 7", notes: null,
        day_date: "2026-10-06", starts_at: "2026-10-06T20:00:00Z", ends_at: "2026-10-07T09:00:00Z", sort_order: 1, removed_at: null, privacy_scope: "crew" },
      { id: CLEO_FLAT, trip_id: TRIP, creator_id: CLEO, title: "Cleo flat", category: "accommodation", status: "planned",
        lat: 38.72, lng: -9.15, location_is_private: true, location_name: "Flat", notes: null, day_date: "2026-10-06",
        starts_at: null, ends_at: null, sort_order: 2, removed_at: null, privacy_scope: "crew" },
    ],
    trip_private_anchor_shares: [
      { plan_item_id: HOTEL, trip_id: TRIP, owner_id: ANA, member_id: BEN, created_at: "2026-10-05T00:00:00Z" },
      { plan_item_id: HOTEL, trip_id: TRIP, owner_id: ANA, member_id: CLEO, created_at: "2026-10-05T00:00:00Z" },
      { plan_item_id: CLEO_FLAT, trip_id: TRIP, owner_id: CLEO, member_id: BEN, created_at: "2026-10-05T00:00:00Z" },
    ],
    route_plans: [], route_stops: [], trip_activity_log: [], plan_editors: [],
  };
}

/** The kernel, as far as these routes need it: apply the command to the store and answer as 2420 does. */
function withKernel(c: FakeClient): FakeClient {
  const store = c._store;
  (c as any).rpc = async (name: string, args: any) => {
    if (name !== "trip_kernel_execute") return { data: null, error: { message: `rpc ${name} not modelled` } };
    const cmd = args.p_command;
    ((c as any).kernelCommands ??= []).push(cmd.type);
    let result: any = null;
    if (cmd.type === "REMOVE_PARTICIPANT") {
      store.trip_members = (store.trip_members ?? []).filter((m: any) => !(m.trip_id === cmd.trip_id && m.user_id === cmd.payload.user_id));
      result = { user_id: cmd.payload.user_id };
    } else if (cmd.type === "REMOVE_PLAN") {
      const row = (store.trip_plan_items ?? []).find((r: any) => r.id === cmd.payload.item_id);
      if (row) row.removed_at = cmd.payload.removed_at;
      result = row;
    } else if (cmd.type === "UPDATE_PLAN" || cmd.type === "MOVE_PLAN") {
      const row = (store.trip_plan_items ?? []).find((r: any) => r.id === cmd.payload.item_id);
      if (row) Object.assign(row, cmd.payload.patch);
      result = row ? { ...row } : null;
    } else {
      return { data: { ok: false, reason: "TRIP_KERNEL_UNAVAILABLE", detail: `fake kernel: ${cmd.type}` }, error: null };
    }
    return { data: { ok: true, duplicate: false, version: 4, event_id: "e-1", sequence: 1, result, contract_version: 2 }, error: null };
  };
  return c;
}

function use(s: Seed, opts: FakeDbOptions = {}, kernel = false): FakeClient {
  const c = makeFakeClient(s, opts);
  if (kernel) withKernel(c);
  _setTestClient(c as never, true);
  _setTestServiceClient(c as never);
  return c;
}

/** On the kernel path, the command really went through the (fake) kernel — the test is not the legacy path twice. */
const sentToKernel = (c: FakeClient, kernel: boolean, type: string) => { if (kernel) assert.ok(((c as any).kernelCommands ?? []).includes(type), `${type} was not sent to the kernel`); };
const grants = (c: FakeClient) => ((c._store.trip_private_anchor_shares ?? []) as Rows).map((g) => `${g.plan_item_id === HOTEL ? "hotel" : "flat"}:${g.member_id === BEN ? "ben" : g.member_id === CLEO ? "cleo" : g.member_id}`).sort();
const planText = async (as: string) => {
  const r = await call(harness.base, "GET", `/trips/${TRIP}/plan`, as);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return JSON.stringify(r.body);
};

let harness: RouterHarness;
before(async () => {
  const all = express.Router();
  all.use(tripsRouter); all.use(routePlanRouter); all.use(anchorSharesRouter);
  harness = await startRouter(all);
});
after(async () => {
  _setTestClient(null, false);
  _setTestServiceClient(null as never);
  await harness.close();
});

const revoke = (as: string, member = BEN, trip = TRIP, item = HOTEL) => call(harness.base, "DELETE", `/trips/${trip}/anchors/${item}/shares/${member}`, as);

describe("R. revoke needs only: you created the item, and it is on this trip", () => {
  it("R1. after the item was made PUBLIC, its creator can still take a grant back", async () => {
    const s = seed(); (s.trip_plan_items[0] as any).location_is_private = false;
    const c = use(s);
    const r = await revoke(ANA);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(grants(c), ["flat:ben", "hotel:cleo"]);
  });
  it("R2. after the item was REMOVED, its creator can still take a grant back", async () => {
    const s = seed(); (s.trip_plan_items[0] as any).removed_at = "2026-10-05T10:00:00Z";
    const c = use(s);
    assert.equal((await revoke(ANA)).status, 200);
    assert.deepEqual(grants(c), ["flat:ben", "hotel:cleo"]);
  });
  it("R3. after the creator LEFT the trip, they can still take a grant back", async () => {
    const s = seed(); s.trip_members = s.trip_members.filter((m) => m.user_id !== ANA);
    const c = use(s);
    assert.equal((await revoke(ANA)).status, 200);
    assert.deepEqual(grants(c), ["flat:ben", "hotel:cleo"]);
  });
  it("R4. with sharing OFF, and with the setting UNREADABLE, a revoke still lands", async () => {
    let c = use(seed({ sharing: false }));
    assert.equal((await revoke(ANA)).status, 200);
    assert.deepEqual(grants(c), ["flat:ben", "hotel:cleo"]);
    c = use(seed(), { errors: { feature_flags: { message: "flags unavailable", code: "57P01" } } });
    const r = await revoke(ANA);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.sharing, "unread", "the answer names the unreadable setting rather than reading it as off");
    assert.equal(r.body.sharingEnabled, false);
    assert.deepEqual(grants(c), ["flat:ben", "hotel:cleo"]);
  });
  it("R5. the organizer cannot revoke Ana's grant, and nothing is removed", async () => {
    const c = use(seed());
    assert.equal((await revoke(ORGANIZER)).status, 403);
    assert.deepEqual(grants(c), ["flat:ben", "hotel:cleo", "hotel:ben"].sort());
  });
  it("R6. an item named under another trip is not found, and nothing is removed", async () => {
    const c = use(seed());
    assert.equal((await revoke(ANA, BEN, OTHER_TRIP)).status, 404);
    assert.equal(grants(c).length, 3);
  });
});

describe("V. a grant counts only while it is still true", () => {
  it("V0. CONTROL: Ben, granted, sees Ana's stay in the plan; Cleo's grant to him shows her flat", async () => {
    use(seed());
    const t = await planText(BEN);
    assert.match(t, SECRET);
    assert.match(t, /Cleo flat/);
  });
  it("V1. the grant's OWNER left the trip (row left behind): the crew no longer sees her place", async () => {
    const s = seed(); s.trip_members = s.trip_members.filter((m) => m.user_id !== ANA);
    use(s);
    const t = await planText(BEN);
    assert.doesNotMatch(t, SECRET);
    assert.match(t, /Cleo flat/, "the other grant, whose owner is still on the trip, still holds");
  });
  it("V2. the GRANTEE was removed (row left behind): his own route plan on the trip shows no stay", async () => {
    const s = seed(); s.trip_members = s.trip_members.filter((m) => m.user_id !== BEN);
    s.route_plans = [{ id: "dddddddd-0000-4000-8000-00000000000d", trip_id: TRIP, owner_user_id: BEN, status: "active", updated_at: "2026-10-02T00:00:00Z", created_at: "2026-10-02T00:00:00Z" }];
    (s.trip_plan_items[1] as any).removed_at = "2026-10-05T00:00:00Z"; // only Ana's stay is in play
    use(s);
    const r = await call(harness.base, "GET", `/route-plans/for-trip/${TRIP}`, BEN);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body?.plan?.tripAccommodationLocation ?? null, null, JSON.stringify(r.body));
  });
  it("V2b. CONTROL for V2: while Ben is a member, the same route plan shows the granted stay", async () => {
    const s = seed();
    s.route_plans = [{ id: "dddddddd-0000-4000-8000-00000000000d", trip_id: TRIP, owner_user_id: BEN, status: "active", updated_at: "2026-10-02T00:00:00Z", created_at: "2026-10-02T00:00:00Z" }];
    (s.trip_plan_items[1] as any).removed_at = "2026-10-05T00:00:00Z";
    use(s);
    const r = await call(harness.base, "GET", `/route-plans/for-trip/${TRIP}`, BEN);
    assert.equal(r.body?.plan?.tripAccommodationLocation?.label, "Casa Segreta");
  });
  it("V3. a grantee whose membership is no longer ACCEPTED (status invited) holds nothing", async () => {
    const s = seed(); (s.trip_members.find((m) => m.user_id === BEN) as any).status = "invited";
    const c = use(s);
    const a = await planItemAccessFor(c as never, TRIP, BEN);
    assert.equal(a.status, "ok");
    assert.equal(a.grants.size, 0);
  });
  it("V4. a grant row whose owner is not the item's creator is ignored", async () => {
    const s = seed();
    s.trip_private_anchor_shares = [{ plan_item_id: HOTEL, trip_id: TRIP, owner_id: CLEO, member_id: BEN, created_at: "2026-10-05T00:00:00Z" }];
    use(s);
    assert.doesNotMatch(await planText(BEN), SECRET);
  });
  it("V5. an UNREADABLE sharing setting is `unread` — the loader says so, the anchor layer is unread, no grant is honoured", async () => {
    const c = use(seed(), { errors: { feature_flags: { message: "flags unavailable", code: "57P01" } } });
    const a = await planItemAccessFor(c as never, TRIP, BEN);
    assert.equal(a.status, "unread");
    assert.equal(a.grants.size, 0);
    const layer = await visiblePrivateAnchorLayer(c as never, TRIP, BEN, [{ id: HOTEL, kind: "private_anchor", lat: 38.7, lng: -9.1, label: null, meta: { ownerId: ANA } } as never]);
    assert.equal(layer.status, "unread");
  });
  it("V6. sharing OFF is `ok` with no grants — off is not unread, and not on", async () => {
    const c = use(seed({ sharing: false }));
    const a = await planItemAccessFor(c as never, TRIP, BEN);
    assert.equal(a.status, "ok");
    assert.equal(a.grants.size, 0);
  });
});

describe("Accepted membership response integrity", () => {
  const acceptedAuthor = { user_id: ANA, role: "member", status: "accepted" };
  function reader(members: unknown, trip: unknown = { owner_id: ORGANIZER }, errorTable?: string, grantOwner = ANA) {
    return createClient("http://127.0.0.1:9", "dummy", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, init) => {
        const url = new URL(String(input));
        const table = url.pathname.split("/").at(-1);
        assert.equal(url.origin, "http://127.0.0.1:9");
        assert.equal(init?.method, "GET");
        if (table === errorTable) return Response.json({ code: "42501", message: "fixture read failure" }, { status: 400 });
        if (table === "feature_flags") return Response.json({ enabled: url.searchParams.get("flag") === "eq.trip_private_anchor_sharing_enabled" });
        if (table === "trip_private_anchor_shares") return Response.json([{ plan_item_id: HOTEL, owner_id: grantOwner }]); if (table === "trip_plan_items" && url.searchParams.get("select") === "id,source_id,source_type,creator_id") return Response.json([]); /* of this plan no item is a gem */ if (table === "blocks") return Response.json([]); // and nobody here blocked anybody
        if (table === "trips") {
          assert.equal(url.searchParams.get("id"), `eq.${TRIP}`);
          assert.equal(url.searchParams.get("select"), "owner_id,status,end_date,timezone");
          return Response.json(trip);
        }
        assert.equal(table, "trip_members");
        assert.equal(url.searchParams.get("trip_id"), `eq.${TRIP}`);
        assert.equal(url.searchParams.get("select"), "user_id,status,role,permissions");
        return Response.json(members);
      } },
    });
  }

  const malformed: Array<[string, unknown]> = [
    ["null", null], ["object", {}], ["string", "unread"], ["null row", [null]],
    ["array row", [[]]], ["missing identity", [{ role: "owner", status: "left" }]],
    ["null identity", [{ user_id: null, role: "owner", status: "left" }]],
    ["padded departed-owner identity", [{ user_id: ` ${ORGANIZER}`, role: "owner", status: "left" }]],
    ["non-UUID identity", [{ user_id: "owner-1", role: "owner", status: "left" }]],
    ["uppercase identity", [{ user_id: TRIP.toUpperCase(), role: "member", status: "accepted" }]],
    ["missing role", [{ user_id: ORGANIZER, status: "accepted" }]],
    ["null role", [{ user_id: ORGANIZER, role: null, status: "accepted" }]],
    ["unknown role", [{ user_id: ORGANIZER, role: "host", status: "accepted" }]],
    ["padded role", [{ user_id: ORGANIZER, role: " owner ", status: "accepted" }]],
    ["unknown status", [{ user_id: ORGANIZER, role: "owner", status: "pending" }]],
    ["empty status", [{ user_id: ORGANIZER, role: "owner", status: "" }]],
    ["padded status", [{ user_id: ORGANIZER, role: "owner", status: " left " }]],
    ["numeric status", [{ user_id: ORGANIZER, role: "owner", status: 0 }]],
    ["malformed tail", [acceptedAuthor, { user_id: ` ${ORGANIZER}`, role: "owner", status: "left" }]],
  ];
  for (const [name, members] of malformed) {
    it(`refuses ${name} before owner fallback, grant admission, or a readable map layer`, async () => {
      const client = reader(members);
      assert.equal(await readAcceptedTripMembers(client, TRIP), null);
      const access = await planItemAccessFor(client, TRIP, ORGANIZER);
      assert.equal(access.status, "unread");
      assert.equal(access.grants.size, 0);
      const layer = await visiblePrivateAnchorLayer(client, TRIP, ORGANIZER, [
        { id: HOTEL, kind: "private_anchor", lat: 38.7, lng: -9.1, label: "Private stay", meta: { ownerId: ANA } },
      ]);
      assert.equal(layer.status, "unread");
    });
  }

  for (const scenario of [
    { name: "trip-owner recipient", viewer: ORGANIZER, creator: ANA, subject: ORGANIZER },
    { name: "nonowner recipient", viewer: BEN, creator: ANA, subject: BEN },
    { name: "trip-owner grant author", viewer: BEN, creator: ORGANIZER, subject: ORGANIZER },
    { name: "nonowner grant author", viewer: ORGANIZER, creator: ANA, subject: ANA },
  ]) {
    for (const order of ["accepted-first", "departed-first"] as const) {
      it(`refuses conflicting duplicate membership for ${scenario.name}, ${order}, before revealing a private place`, async () => {
        const role = scenario.subject === ORGANIZER ? "owner" : "member";
        const accepted = { user_id: scenario.subject, role, status: "accepted" };
        const departed = { ...accepted, status: "left" };
        const distinct = [...new Set([scenario.viewer, scenario.creator])]
          .filter((identity) => identity !== scenario.subject)
          .map((identity) => ({ user_id: identity, role: identity === ORGANIZER ? "owner" : "member", status: "accepted" }));
        const clientFor = (members: unknown) => reader(members, { owner_id: ORGANIZER }, undefined, scenario.creator);
        const privatePlan = { id: HOTEL, creator_id: scenario.creator, privacy_scope: "crew", location_is_private: true,
          removed_at: null, title: "Casa Segreta", location_name: "Rua do Segredo 7", lat: 38.70417, lng: -9.13853 };
        const point = { id: HOTEL, kind: "private_anchor", lat: 38.70417, lng: -9.13853, label: "Casa Segreta", meta: { ownerId: scenario.creator } };
        const valid = await planItemAccessFor(clientFor([...distinct, accepted]), TRIP, scenario.viewer);
        assert.equal(canSeePlanItemLocation(valid, privatePlan), true);
        const left = await planItemAccessFor(clientFor([...distinct, departed]), TRIP, scenario.viewer);
        assert.equal(left.status, "ok");
        assert.equal(left.grants.size, 0);
        assert.equal(canSeePlanItemLocation(left, privatePlan), false);
        const conflicting = clientFor([...distinct, ...(order === "accepted-first" ? [accepted, departed] : [departed, accepted])]);
        const access = await planItemAccessFor(conflicting, TRIP, scenario.viewer);
        const layer = await visiblePrivateAnchorLayer(conflicting, TRIP, scenario.viewer, [point]);
        const filtered = withholdPrivatePlanItems([privatePlan], access);
        assert.equal(canSeePlanItemLocation(access, privatePlan), false,
          JSON.stringify({ grants: [...access.grants], status: access.status, filtered, layer }));
        assert.doesNotMatch(JSON.stringify(filtered), SECRET);
        assert.equal(access.status, "unread");
        assert.equal(access.grants.size, 0);
        assert.equal(layer.status, "unread");
        assert.equal(await readAcceptedTripMembers(conflicting, TRIP), null);
        assert.equal(canSeePlanItemLocation(access, { ...privatePlan, creator_id: scenario.viewer }), true);
      });
    }
  }

  it("preserves legitimate empty membership, absent trip, all crew roles and legacy null or absent status", async () => {
    assert.deepEqual(await readAcceptedTripMembers(reader([]), TRIP), new Set([ORGANIZER]));
    assert.deepEqual(await readAcceptedTripMembers(reader([], null), TRIP), new Set());
    for (const role of ["owner", "co_host", "member", "viewer"]) {
      for (const status of ["accepted", null, undefined]) {
        assert.deepEqual(await readAcceptedTripMembers(reader([{ user_id: BEN, role, status }]), TRIP), new Set([BEN, ORGANIZER]));
      }
    }
  });
  it("keeps explicit inactive and invited-role owners excluded, without falling back", async () => {
    for (const status of ["invited", "declined", "removed", "left"]) {
      assert.deepEqual(await readAcceptedTripMembers(reader([{ user_id: ORGANIZER, role: "owner", status }]), TRIP), new Set());
    }
    assert.deepEqual(await readAcceptedTripMembers(reader([{ user_id: ORGANIZER, role: "invited", status: "accepted" }]), TRIP), new Set());
  });
  it("keeps a valid grant and map layer while membership is readable", async () => {
    const client = reader([acceptedAuthor]);
    const access = await planItemAccessFor(client, TRIP, ORGANIZER);
    assert.equal(access.status, "ok");
    assert.deepEqual(access.grants, new Map([[HOTEL, ANA]]));
    const layer = await visiblePrivateAnchorLayer(client, TRIP, ORGANIZER, [
      { id: HOTEL, kind: "private_anchor", lat: 38.7, lng: -9.1, label: "Private stay", meta: { ownerId: ANA } },
    ]);
    assert.equal(layer.status, "ok");
    assert.match(JSON.stringify(layer), /Private stay/);
  });
  for (const [name, trip] of [["missing owner", {}], ["empty owner", { owner_id: "" }], ["padded owner", { owner_id: ` ${ORGANIZER}` }]] as const) {
    it(`refuses a malformed ${name} record`, async () => {
      assert.equal(await readAcceptedTripMembers(reader([acceptedAuthor], trip), TRIP), null); }); }
  it("a trip whose organizer deleted the account has its accepted members, and nobody else", async () => {
    assert.deepEqual(await readAcceptedTripMembers(reader([acceptedAuthor, { user_id: BEN, role: "invited", status: "invited" }], { owner_id: null }), TRIP), new Set([ANA])); });
  for (const table of ["trips", "trip_members"]) {
    it(`keeps a returned ${table} failure unread`, async () => {
      assert.equal(await readAcceptedTripMembers(reader([acceptedAuthor], { owner_id: ORGANIZER }, table), TRIP), null);
    });
  }
});

describe("C. grants are cleared where they stop being true", () => {
  for (const kernel of [false, true]) {
    const k = kernel ? "kernel" : "legacy";
    it(`C1-${k}. removing BEN from the trip clears every grant TO him, and only those`, async () => {
      const c = use(seed({ kernel }), {}, kernel);
      const r = await call(harness.base, "DELETE", `/trips/${TRIP}/members/${BEN}`, ORGANIZER);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      sentToKernel(c, kernel, "REMOVE_PARTICIPANT");
      assert.deepEqual(grants(c), ["hotel:cleo"]);
    });
    it(`C2-${k}. removing ANA clears every grant BY her, and only those`, async () => {
      const c = use(seed({ kernel }), {}, kernel);
      const r = await call(harness.base, "DELETE", `/trips/${TRIP}/members/${ANA}`, ORGANIZER);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      sentToKernel(c, kernel, "REMOVE_PARTICIPANT");
      assert.deepEqual(grants(c), ["flat:ben"]);
    });
    it(`C3-${k}. Ana making her stay PUBLIC clears its grants first — and a later re-privatising revives none`, async () => {
      const c = use(seed({ kernel }), {}, kernel);
      let r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ANA, { locationIsPrivate: false });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      sentToKernel(c, kernel, "UPDATE_PLAN");
      assert.deepEqual(grants(c), ["flat:ben"]);
      r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ANA, { locationIsPrivate: true });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.doesNotMatch(await planText(BEN), SECRET, "the old grant did not come back with the privacy");
    });
    it(`C4-${k}. PATCH /remove clears the removed item's grants, and only those`, async () => {
      const c = use(seed({ kernel }), {}, kernel);
      const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}/remove`, ANA);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      sentToKernel(c, kernel, "REMOVE_PLAN");
      assert.deepEqual(grants(c), ["flat:ben"]);
    });
    it(`C5-${k}. DELETE of the item clears its grants, and only those`, async () => {
      const c = use(seed({ kernel }), {}, kernel);
      const r = await call(harness.base, "DELETE", `/trips/${TRIP}/plan/items/${HOTEL}`, ANA);
      assert.ok(r.status === 200 || r.status === 204, JSON.stringify(r.body));
      sentToKernel(c, kernel, "REMOVE_PLAN");
      assert.deepEqual(grants(c), ["flat:ben"]);
    });
  }
  it("C6. CONTROL: an edit that keeps the item private (its time) clears nothing", async () => {
    const c = use(seed());
    const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ANA, { startsAt: "2026-10-06T21:00:00Z" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(grants(c).length, 3);
  });
  it("C7. if the grants cannot be cleared, the item is NOT made public — refused, retryable, nothing written", async () => {
    const c = use(seed(), { errors: { trip_private_anchor_shares: { message: "grants unavailable", code: "57P01", ops: ["delete"] } } });
    const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ANA, { locationIsPrivate: false });
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal((c._store.trip_plan_items[0] as any).location_is_private, true);
  });
  it("C8. a member removal whose clearing fails still removes the member (logged), and the read-time rule still denies", async () => {
    const s = seed();
    s.route_plans = [{ id: "dddddddd-0000-4000-8000-00000000000d", trip_id: TRIP, owner_user_id: BEN, status: "active", updated_at: "2026-10-02T00:00:00Z", created_at: "2026-10-02T00:00:00Z" }];
    (s.trip_plan_items[1] as any).removed_at = "2026-10-05T00:00:00Z";
    const c = use(s, { errors: { trip_private_anchor_shares: { message: "grants unavailable", code: "57P01", ops: ["delete"] } } });
    const r = await call(harness.base, "DELETE", `/trips/${TRIP}/members/${BEN}`, ORGANIZER);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(grants(c).length, 3, "vacuity guard: the clearing really failed");
    const rp = await call(harness.base, "GET", `/route-plans/for-trip/${TRIP}`, BEN);
    assert.equal(rp.body?.plan?.tripAccommodationLocation ?? null, null);
  });
});

describe("E. nobody but its creator changes a private item, the organizer included", () => {
  it("E1. a change of place or title is refused, and the row is untouched", async () => {
    const c = use(seed());
    for (const body of [{ lat: 1, lng: 1 }, { title: "Renamed" }, { locationName: "Elsewhere" }, { notes: "x" }, { locationIsPrivate: false }]) {
      const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ORGANIZER, body);
      assert.equal(r.status, 403, `${JSON.stringify(body)} → ${r.status} ${JSON.stringify(r.body)}`);
    }
    const row = c._store.trip_plan_items[0] as any;
    assert.deepEqual([row.title, row.lat, row.location_name, row.location_is_private], ["Casa Segreta", 38.70417, "Rua do Segredo 7", true]);
    assert.equal(grants(c).length, 3);
  });
  it("E2. so is a change of time or of status, and the row is untouched", async () => {
    const c = use(seed()), was = JSON.stringify(c._store.trip_plan_items[0]);
    for (const body of [{ startsAt: "2026-10-06T21:00:00Z" }, { dayDate: "2026-10-07" }, { status: "confirmed" }, { status: "done" }, { lockType: "fixed" }]) {
      const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ORGANIZER, body);
      assert.deepEqual([r.status, JSON.stringify(c._store.trip_plan_items[0])], [403, was], `${JSON.stringify(body)} → ${JSON.stringify(r.body)}`);
    }
  });
  it("E3. on the kernel path the same refusal holds before any command is sent", async () => {
    const c = use(seed({ kernel: true }), {}, true);
    const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ORGANIZER, { lat: 1, lng: 1 });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal((c._store.trip_plan_items[0] as any).lat, 38.70417);
  });
});

describe("E-§90. census-trips §90 (TR116): another member's PRIVATE-scoped plan, a public place, under the organizer's PATCH", () => {
  const scopedSeed = (o: { kernel?: boolean } = {}) => {
    const s = seed(o);
    Object.assign(s.trip_plan_items[0]!, { location_is_private: false, privacy_scope: "private" });
    return s;
  };
  it("E-§90.1 the organizer cannot widen the scope, nor rename or move it; the row is untouched", async () => {
    const c = use(scopedSeed());
    for (const body of [{ privacyScope: "crew" }, { privacyScope: "public" }, { title: "Renamed" }, { lat: 1, lng: 1 }]) {
      const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ORGANIZER, body);
      assert.equal(r.status, 403, `${JSON.stringify(body)} → ${r.status} ${JSON.stringify(r.body)}`);
    }
    const row = c._store.trip_plan_items[0] as any;
    assert.deepEqual([row.privacy_scope, row.title, row.lat], ["private", "Casa Segreta", 38.70417]);
  });
  it("E-§90.2 nor change its time; its place in the list is his, and the answer to that is nothing of the plan (§96: its slot inherits its privacy)", async () => {
    const c = use(scopedSeed()), was = (c._store.trip_plan_items[0] as any).starts_at;
    const time = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ORGANIZER, { startsAt: "2026-10-06T21:00:00Z" });
    assert.deepEqual([time.status, (c._store.trip_plan_items[0] as any).starts_at], [403, was], JSON.stringify(time.body));
    const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ORGANIZER, { sortOrder: 7 });
    assert.deepEqual([r.status, r.body.hidden, r.body.startsAt], [200, true, undefined], "not even its time window");
    assert.doesNotMatch(JSON.stringify(r.body), SECRET);
  });
  it("E-§90.3 CONTROL: the creator widens her own plan's scope", async () => {
    const c = use(scopedSeed());
    const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ANA, { privacyScope: "crew" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((c._store.trip_plan_items[0] as any).privacy_scope, "crew");
  });
  it("E-§90.4 on the kernel path the same refusal holds before any command is sent", async () => {
    const c = use(scopedSeed({ kernel: true }), {}, true);
    const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ORGANIZER, { privacyScope: "crew" });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal((c._store.trip_plan_items[0] as any).privacy_scope, "private");
  });
});

describe("E. what the refusal of such an edit says", () => {
  it("E4. the refusal is one sentence, whatever was to be changed: it names no field and promises nothing", async () => {
    use(seed());
    const said = async (body: object) => (await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ORGANIZER, body)).body;
    const ONE = { error: "forbidden", message: "Only the person who added this private plan can change it." };
    assert.deepEqual(await said({ title: "Renamed" }), ONE);
    assert.deepEqual(await said({ locationName: "Elsewhere", lat: 1, lng: 1 }), ONE);
    assert.deepEqual(await said({ title: "Renamed", notes: "x", locationName: "Elsewhere", status: "confirmed" }), ONE);
    assert.deepEqual([await said({ locationIsPrivate: false }), await said({ status: "done" }), await said({ startsAt: "2026-10-06T21:00:00Z" }), await said({ startsAt: "not a time" })], [ONE, ONE, ONE, ONE]);
  });
  for (const kernel of [false, true]) it(`E5. what the refusal says is true: the person who added it changes ${kernel ? "its time on the kernel path" : "its status and time, and its order stays the organizer's"}`, async () => {
    const c = use(seed({ kernel }), {}, kernel);
    const r = await call(harness.base, "PATCH", `/trips/${TRIP}/plan/items/${HOTEL}`, ANA, { ...(kernel ? {} : { status: "confirmed" }), dayDate: "2026-10-06", startsAt: "2026-10-06T21:00:00" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(JSON.stringify(r.body), SECRET);
    const row = c._store.trip_plan_items[0] as any;
    assert.deepEqual([row.status, row.starts_at.slice(0, 16), row.title, row.location_name], [kernel ? "planned" : "confirmed", "2026-10-06T21:00", "Casa Segreta", "Rua do Segredo 7"]);
    if (kernel) return; // the stand-in models neither CONFIRM_PLAN nor REORDER_PLAN
    const moved = await call(harness.base, "POST", `/trips/${TRIP}/plan/items/${HOTEL}/reorder`, ORGANIZER, { sortOrder: 7000 });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.doesNotMatch(JSON.stringify(moved.body), SECRET);
    assert.equal((c._store.trip_plan_items[0] as any).sort_order, 7000);
  });
});

describe("M. migration 3972, by its text", () => {
  const dir = new URL("../migrations/", import.meta.url);
  const file = readdirSync(dir).find((f) => f.startsWith("3972_"))!;
  const raw = readFileSync(new URL(file, dir), "utf8");
  const sql = raw.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
  const policy = sql.slice(sql.indexOf('CREATE POLICY "plan_items_select"'), sql.indexOf(";", sql.indexOf('CREATE POLICY "plan_items_select"')));
  const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION authz.private_anchor_granted"), sql.indexOf("$fn$;", sql.indexOf("CREATE OR REPLACE FUNCTION authz.private_anchor_granted")));

  it("M1. plan_items_select keeps 2337's two clauses and adds owner-only: non-private, own, or a live grant", () => {
    assert.match(policy, /trip_plan_items\.removed_at IS NULL/);
    assert.match(policy, /authz\.is_trip_crew\(trip_plan_items\.trip_id\)/);
    assert.match(policy, /trip_plan_items\.location_is_private IS NOT TRUE/);
    assert.match(policy, /trip_plan_items\.creator_id = auth\.uid\(\)/);
    assert.match(policy, /authz\.private_anchor_granted\(trip_plan_items\.id, trip_plan_items\.creator_id, trip_plan_items\.trip_id\)/);
  });
  it("M2. no unqualified column and no self-comparison (the `x.c = x.c` tautology) in the policy", () => {
    const pred = policy.slice(policy.indexOf("USING"));
    const cols = [...pred.matchAll(/\b(removed_at|trip_id|location_is_private|creator_id|id)\b/g)];
    for (const m of cols) assert.equal(pred.slice(m.index! - "trip_plan_items.".length, m.index!), "trip_plan_items.", `unqualified ${m[1]}`);
    assert.doesNotMatch(pred, /(\w+\.\w+)\s*=\s*\1\b/);
  });
  it("M3. the helper cannot recurse (reads no trip_plan_items), reads the viewer itself, is SECURITY DEFINER with a pinned search_path", () => {
    assert.doesNotMatch(fn, /trip_plan_items/);
    assert.match(fn, /g\.member_id = auth\.uid\(\)/);
    assert.match(fn, /SECURITY DEFINER/);
    assert.match(fn, /SET search_path TO 'public', 'pg_catalog'/);
    assert.match(fn, /trip_private_anchor_sharing_enabled/);
    assert.match(fn, /coalesce\(m\.status, 'accepted'\) = 'accepted'/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION authz\.private_anchor_granted\(uuid, uuid, uuid\) TO anon, authenticated, service_role;/);
  });
  it("M4. both clearing triggers exist, on the events that end (or begin) a grant's truth", () => {
    assert.match(sql, /AFTER INSERT OR DELETE OR UPDATE OF role, status, user_id, trip_id ON public\.trip_members/);
    assert.match(sql, /AFTER UPDATE OF location_is_private, removed_at ON public\.trip_plan_items/);
    assert.match(sql, /IF NEW\.location_is_private IS NOT TRUE OR NEW\.removed_at IS NOT NULL THEN/);
  });
  it("M5. postconditions assert the policy clauses and the triggers; the rollback refuses while sharing is on and says it reopens the read", () => {
    assert.match(raw, /POSTCONDITION FAILED \(3972\): plan_items_select does not carry the owner-only clause/);
    assert.match(raw, /expected 2 grant-clearing triggers/);
    const rb = readFileSync(new URL("../../../../db/rollback/2026-10-05-3972-trip-private-anchor-rls-and-grant-lifecycle-rollback.sql", import.meta.url), "utf8");
    assert.match(rb, /REOPENS A PRIVACY HOLE/);
    assert.match(rb, /ROLLBACK REFUSED \(3972\)/);
    assert.match(rb, /FOR SELECT USING \( removed_at IS NULL AND authz\.is_trip_crew\(trip_id\) \);/);
  });
});
