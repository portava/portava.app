/**
 * The join flow's reads, when the database does not answer — Trips lane,
 * census-trips §79.
 *
 * supabase-js RESOLVES `{ data: null, error }` on a database error; it does
 * not throw. Each route below read with `const { data } = await …` and turned
 * that `null` into a sentence about the trip that no query had answered:
 *
 *   accept-invite / decline-invite  "No invitation found for this trip" (404)
 *                                   — to an invited traveller, on an outage;
 *                                   404 is not retryable, so the app stops.
 *   invitable-users                 an unreadable crew roster offered the
 *                                   trip's own crew as people to invite; an
 *                                   unreadable friend list or profile read
 *                                   said "nobody to invite".
 *   plan-editable-trips             an unreadable `plan_editors` silently
 *                                   dropped every specific_members trip from
 *                                   the "add to a trip" picker.
 *   GET /trips/join-requests        the review queue was the OWNER's trips
 *                                   only, so a co-host — whom the approve and
 *                                   decline routes accept as a host — had no
 *                                   queue at all (census-trips §77.6, F06).
 *
 * Every failure here must be 503 `degraded_unavailable` (retryable), and every
 * control case (the read answered) must keep its old answer.
 *
 * Run: node --import tsx/esm --test src/test/tripJoinFlowReadFailures.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import tripsRouter from "../routes/trips.js";
import tripsExpansionRouter from "../routes/trips-expansion.js";
import routePlanRouter from "../routes/routePlan.js";
import tripReadinessRouter from "../routes/tripReadiness.js";
import geofenceRouter from "../routes/geofence.js";

const ALICE = "aaaaaaaa-0000-4000-8000-000000000001"; // owner
const BOB = "bbbbbbbb-0000-4000-8000-000000000002";   // invited / co-host
const CARL = "cccccccc-0000-4000-8000-000000000003";  // crew member
const DORA = "dddddddd-0000-4000-8000-000000000004";  // friend of Alice
const EVE = "eeeeeeee-0000-4000-8000-000000000005";   // join requester
const TRIP = "11111111-0000-4000-8000-000000000001";
const TRIP2 = "22222222-0000-4000-8000-000000000002";

type Row = Record<string, any>;
interface State { [table: string]: Row[] }

/**
 * Which reads fail: `${table}:${kind}` where kind is "one" (maybeSingle/single)
 * or "list", optionally narrowed to reads filtered by `.eq(col)` as
 * `${table}:${kind}@${col}` — the two directions of a friendship are two reads.
 */
type FailKey = string;

function baseState(): State {
  return {
    trips: [
      { id: TRIP, owner_id: ALICE, title: "Lisbon", visibility: "private", plan_edit_permission: "specific_members", destination_city: "Lisbon" },
      { id: TRIP2, owner_id: CARL, title: "Porto", visibility: "private", plan_edit_permission: "owner_only", destination_city: "Porto" },
    ],
    trip_members: [
      { trip_id: TRIP, user_id: ALICE, role: "owner", status: "accepted" },
      { trip_id: TRIP, user_id: CARL, role: "member", status: "accepted" },
      { trip_id: TRIP2, user_id: CARL, role: "owner", status: "accepted" },
    ],
    user_friendships: [{ user_a: ALICE, user_b: DORA }, { user_a: CARL, user_b: ALICE }],
    profiles: [ALICE, BOB, CARL, DORA, EVE].map((id) => ({ id, handle: `h${id.slice(0, 4)}`, name: id.slice(0, 4), avatar_url: null })),
    plan_editors: [{ trip_id: TRIP, user_id: CARL }],
    trip_join_requests: [
      { id: "99999999-0000-4000-8000-000000000001", trip_id: TRIP, user_id: EVE, status: "pending", message: null, created_at: "2026-10-01T00:00:00Z" },
      { id: "99999999-0000-4000-8000-000000000002", trip_id: TRIP2, user_id: EVE, status: "pending", message: null, created_at: "2026-10-01T00:00:00Z" },
    ],
    blocks: [],
    profile_privacy_settings: [],
  };
}

function makeClient(state: State, fail: Set<FailKey>, users: Record<string, string>) {
  function from(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    const eqCols: string[] = [];
    let op: "select" | "update" | "delete" | "insert" | "upsert" = "select";
    let payload: any = null;
    const failed = (kind: string) => fail.has(`${table}:${kind}`) || eqCols.some((c) => fail.has(`${table}:${kind}@${c}`));
    const rows = () => (state[table] ?? []).filter((r) => filters.every((f) => f(r)));
    const b: any = {
      select() { return b; },
      update(p: any) { op = "update"; payload = p; return b; },
      delete() { op = "delete"; return b; },
      insert(p: any) { op = "insert"; payload = p; return b; },
      upsert(p: any) { op = "upsert"; payload = p; return b; },
      eq(c: string, v: any) { eqCols.push(c); filters.push((r) => r[c] === v); return b; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== v); return b; },
      in(c: string, vs: any[]) { filters.push((r) => vs.includes(r[c])); return b; },
      is(c: string, v: any) { filters.push((r) => (r[c] ?? null) === v); return b; },
      not() { return b; },
      or() { return b; },
      order() { return b; },
      limit() { return b; },
      range() { return b; },
      async maybeSingle() {
        if (op !== "select") return { data: null, error: null };
        if (failed("one")) return { data: null, error: { message: "boom", code: "08006" } };
        const m = rows();
        return { data: m[0] ? { ...m[0] } : null, error: null };
      },
      async single() { return b.maybeSingle(); },
      then(onF: any, onR: any) {
        let out: any;
        if (op === "update") { for (const r of rows()) Object.assign(r, payload); out = { data: null, error: null }; }
        else if (op === "delete") { state[table] = (state[table] ?? []).filter((r) => !filters.every((f) => f(r))); out = { data: null, error: null }; }
        else if (op === "insert" || op === "upsert") out = { data: null, error: null };
        else if (failed("list")) out = { data: null, error: { message: "boom", code: "08006" } };
        else out = { data: rows().map((r) => ({ ...r })), error: null };
        return Promise.resolve(out).then(onF, onR);
      },
    };
    return b;
  }
  return {
    from,
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getUser: async (token: string) => {
        const id = users[token];
        return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: "bad" } };
      },
    },
  };
}

async function withServer(state: State, fail: Set<FailKey>, fn: (port: number) => Promise<void>) {
  const client = makeClient(state, fail, { alice: ALICE, bob: BOB, carl: CARL });
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  app.use("/api", tripsExpansionRouter);
  app.use("/api", tripsRouter);
  for (const router of [routePlanRouter, tripReadinessRouter, geofenceRouter]) app.use("/api", router);
  app.use(globalErrorHandler as any);
  const srv = createServer(app);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  try {
    await fn((srv.address() as any).port);
  } finally {
    srv.closeAllConnections();
    await new Promise<void>((r) => srv.close(() => r()));
    _setTestServiceClient(null as any);
  }
}

async function call(port: number, method: string, path: string, token: string) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", connection: "close" },
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

describe("accept-invite / decline-invite: an unreadable invitation is not an absent one", () => {
  for (const action of ["accept-invite", "decline-invite"]) {
    it(`${action}: unreadable trip_members → 503 degraded_unavailable, nothing written`, async () => {
      const s = baseState();
      s.trip_members.push({ trip_id: TRIP, user_id: BOB, role: "invited", status: "accepted" });
      const before = JSON.stringify(s.trip_members);
      await withServer(s, new Set(["trip_members:one"]), async (port) => {
        const r = await call(port, "POST", `/api/trips/${TRIP}/${action}`, "bob");
        assert.equal(r.status, 503, JSON.stringify(r.body));
        assert.equal(r.body?.error, "degraded_unavailable");
        assert.notEqual(r.body?.error, "not_found");
      });
      assert.equal(JSON.stringify(s.trip_members), before, "a refused read writes nothing");
    });

    it(`${action}: control — a READ that finds no row is still 404 not_found`, async () => {
      await withServer(baseState(), new Set(), async (port) => {
        const r = await call(port, "POST", `/api/trips/${TRIP}/${action}`, "bob");
        assert.equal(r.status, 404);
        assert.equal(r.body?.error, "not_found");
      });
    });
  }
});

describe("GET /trips/:tripId/invitable-users: no picker out of a read that failed", () => {
  it("control — every read answers: crew are crew, friends are invitable", async () => {
    await withServer(baseState(), new Set(), async (port) => {
      const r = await call(port, "GET", `/api/trips/${TRIP}/invitable-users`, "alice");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.groupMembers.map((u: any) => u.id), [CARL]);
      assert.deepEqual(r.body.otherFollowers.map((u: any) => u.id), [DORA]);
    });
  });

  it("a co-host is crew, not someone to invite; a member who left is invitable again", async () => {
    const s = baseState();
    s.user_friendships.push({ user_a: ALICE, user_b: BOB });
    s.trip_members.push({ trip_id: TRIP, user_id: BOB, role: "co_host", status: "accepted" });
    s.trip_members.find((m) => m.user_id === CARL && m.trip_id === TRIP)!.status = "left";
    await withServer(s, new Set(), async (port) => {
      const r = await call(port, "GET", `/api/trips/${TRIP}/invitable-users`, "alice");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.groupMembers.map((u: any) => u.id), [BOB]);
      assert.deepEqual(r.body.otherFollowers.map((u: any) => u.id).sort(), [CARL, DORA].sort());
    });
  });

  it("the organizer without a trip_members row is crew, not someone to invite; unread, there is no picker (CB98)", async () => {
    const s = baseState();
    s.trip_members = s.trip_members.filter((m) => !(m.trip_id === TRIP && m.user_id === ALICE));
    await withServer(s, new Set(), async (port) => {
      const r = await call(port, "GET", `/api/trips/${TRIP}/invitable-users`, "carl");
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([r.body.groupMembers.map((u: any) => u.id), r.body.otherFollowers], [[ALICE], []]);
    });
    await withServer(baseState(), new Set(["trips:one"]), async (port) => {
      assert.equal((await call(port, "GET", `/api/trips/${TRIP}/invitable-users`, "carl")).status, 503);
    });
  });

  it("somebody who keeps only the trip's record is no crew: a meetup invite would be refused (CB98); while the trip goes on they can be invited to it", async () => {
    const s = baseState(), lisbon = s.trips.find((t) => t.id === TRIP)!;
    Object.assign(s.trip_members.find((m) => m.user_id === CARL && m.trip_id === TRIP)!, { permissions: { access: "retained_record_only" } });
    await withServer(s, new Set(), async (port) => {
      for (const [status, offered] of [["active", [CARL, DORA]], ["completed", [DORA]]] as const) {
        lisbon.status = status;
        const r = await call(port, "GET", `/api/trips/${TRIP}/invitable-users`, "alice");
        assert.deepEqual([r.body.groupMembers, r.body.otherFollowers.map((u: any) => u.id).sort()], [[], offered], status);
      }
    });
  });

  it("does not offer an existing invitation, removed, declined or retained-only membership", async () => {
    const s = baseState();
    const guest = s.trip_members.find(m => m.user_id === CARL && m.trip_id === TRIP)!;
    await withServer(s, new Set(), async port => {
      for (const [role,status,permissions] of [
        ["member","removed",null], ["viewer","declined",null], ["invited","invited",null],
        ["invited","accepted",null], ["co_host","left",{access:"retained_record_only"}],
      ] as const) {
        Object.assign(guest,{role,status,permissions});
        const reply = await call(port,"GET",`/api/trips/${TRIP}/invitable-users`,"alice");
        assert.equal(reply.status,200);
        assert.deepEqual(reply.body.groupMembers,[]);
        assert.deepEqual(reply.body.otherFollowers.map((u: {id:string}) => u.id),[DORA]);
      }
    });
  });

  for (const [key, what] of [
    ["trip_members:list", "the crew roster (crew would be offered as people to invite)"],
    ["user_friendships:list@user_a", "the friends the caller added (\"nobody to invite\")"],
    ["user_friendships:list@user_b", "the friends who added the caller (half a picker)"],
    ["profiles:list", "the profiles (every person dropped)"],
  ] as const) {
    it(`unreadable ${what} → 503 degraded_unavailable`, async () => {
      await withServer(baseState(), new Set([key]), async (port) => {
        const r = await call(port, "GET", `/api/trips/${TRIP}/invitable-users`, "alice");
        assert.equal(r.status, 503, JSON.stringify(r.body));
        assert.equal(r.body?.error, "degraded_unavailable");
      });
    });
  }
});

describe("GET /me/plan-editable-trips: an unreadable editor list does not drop trips", () => {
  it("control — a specific_members editor sees the trip", async () => {
    await withServer(baseState(), new Set(), async (port) => {
      const r = await call(port, "GET", `/api/me/plan-editable-trips`, "carl");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.trips.map((t: any) => t.id).sort(), [TRIP, TRIP2].sort());
    });
  });

  it("unreadable plan_editors → 503, not a picker without the trip", async () => {
    await withServer(baseState(), new Set(["plan_editors:list"]), async (port) => {
      const r = await call(port, "GET", `/api/me/plan-editable-trips`, "carl");
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.equal(r.body?.error, "degraded_unavailable");
    });
  });
});

describe("GET /trips/join-requests: the co-host's review queue (TRIP-F06)", () => {
  it("the owner sees the requests on the trips they own", async () => {
    await withServer(baseState(), new Set(), async (port) => {
      const r = await call(port, "GET", `/api/trips/join-requests`, "alice");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.requests.map((q: any) => q.tripId), [TRIP]);
    });
  });

  it("an accepted co-host sees the requests on the trip they co-host", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP, user_id: BOB, role: "co_host", status: "accepted" });
    await withServer(s, new Set(), async (port) => {
      const r = await call(port, "GET", `/api/trips/join-requests`, "bob");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.requests.map((q: any) => q.tripId), [TRIP]);
    });
  });

  it("a plain member, an invited co-host and a co-host who left see nothing", async () => {
    for (const row of [
      { role: "member", status: "accepted" },
      { role: "co_host", status: "left" },
      { role: "invited", status: "accepted" },
    ]) {
      const s = baseState();
      s.trip_members.push({ trip_id: TRIP, user_id: BOB, ...row });
      await withServer(s, new Set(), async (port) => {
        const r = await call(port, "GET", `/api/trips/join-requests`, "bob");
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.requests, [], JSON.stringify(row));
      });
    }
  });

  it("a trip both owned and co-hosted is listed once", async () => {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP2, user_id: ALICE, role: "co_host", status: "accepted" });
    await withServer(s, new Set(), async (port) => {
      const r = await call(port, "GET", `/api/trips/join-requests`, "alice");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.requests.map((q: any) => q.tripId).sort(), [TRIP, TRIP2].sort());
    });
  });

  it("an unreadable co-host roster → 503, not the owner's half presented as the queue", async () => {
    await withServer(baseState(), new Set(["trip_members:list"]), async (port) => {
      const r = await call(port, "GET", `/api/trips/join-requests`, "alice");
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.equal(r.body?.error, "degraded_unavailable");
    });
  });
});

describe("trip picker membership and invitation lifecycle", () => {
  it("returns current crew, pending invites and no withdrawn people for the legacy owner", async () => {
    const s = baseState();
    s.trip_members = s.trip_members.filter(r => r.user_id !== ALICE);
    s.trip_members.find(r => r.trip_id === TRIP)!.status = "left";
    s.trip_members.push(
      { trip_id: TRIP, user_id: BOB, role: "co_host", status: "accepted" },
      { trip_id: TRIP, user_id: DORA, role: "viewer", status: null },
      { trip_id: TRIP, user_id: EVE, role: "invited", status: "accepted" },
      { trip_id: TRIP, user_id: "retired", role: "invited", status: "removed" },
    );
    await withServer(s, new Set(), async port => {
      const r = await call(port, "GET", `/api/trips/${TRIP}/members`, "alice");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.members.map((m: Row) => m.id).sort(), [BOB, DORA].sort());
      assert.deepEqual(r.body.invited.map((m: Row) => m.id), [EVE]);
    });
  });

  for (const status of ["removed","left","declined"]) {
    it(`a ${status} invitation is neither visible nor actionable`, async () => {
      const s = baseState();
      s.trip_members.push({trip_id: TRIP, user_id: BOB, role:"invited", status});
      const before = JSON.stringify(s.trip_members);
      await withServer(s, new Set(), async port => {
        const pending = await call(port, "GET", "/api/me/trip-invites/pending", "bob");
        assert.equal(pending.status, 200);
        assert.deepEqual(pending.body.invites, []);
        for (const action of ["accept-invite","decline-invite"]) {
          const r = await call(port, "POST", `/api/trips/${TRIP}/${action}`, "bob");
          assert.equal(r.status, 404);
        }
      });
      assert.equal(JSON.stringify(s.trip_members), before);
    });
  }
});

/**
 * Carl and Bob stay on Alice's trip after one of them blocked the other. The row and the id stay, so that a member
 * can still be counted, removed and reported; the handle, the name and the photo go. Alice (or Carl) is the control.
 */
describe("a person's identity across a block, in what a trip answers", () => {
  const PLAN = "33333333-0000-4000-8000-000000000001", LINK = "44444444-0000-4000-8000-000000000001";
  type Seen = Record<string, unknown>;
  const DOORS: ReadonlyArray<readonly [name: string, viewer: "alice" | "carl", other: string, control: string, path: string, row: (body: any, id: string) => Seen, named: (id: string) => Seen, bare: (id: string) => Seen]> = [
    ["the members", "carl", BOB, ALICE, `/api/trips/${TRIP}/members`,
      (b, id) => { const m = [...b.members, ...b.invited].find((u: any) => u.id === id); return { handle: m.handle, name: m.name, photo: m.avatarUrl }; },
      (id) => ({ handle: `h${id.slice(0, 4)}`, name: id.slice(0, 4), photo: `p/${id}` }), () => ({ handle: "", name: "", photo: null })],
    ["a pending invitation in the members", "carl", EVE, ALICE, `/api/trips/${TRIP}/members`,
      (b, id) => { const m = [...b.members, ...b.invited].find((u: any) => u.id === id); return { handle: m.handle, name: m.name, photo: m.avatarUrl }; },
      (id) => ({ handle: `h${id.slice(0, 4)}`, name: id.slice(0, 4), photo: `p/${id}` }), () => ({ handle: "", name: "", photo: null })],
    ["the join requests, to a co-host", "carl", EVE, DORA, "/api/trips/join-requests",
      (b, id) => { const r = b.requests.find((q: any) => q.id === (id === EVE ? "99999999-0000-4000-8000-000000000001" : "99999999-0000-4000-8000-000000000003")); return { status: r.status, handle: r.user?.handle, photo: r.user?.avatarUrl }; },
      (id) => ({ status: "pending", handle: `h${id.slice(0, 4)}`, photo: `p/${id}` }), () => ({ status: "pending", handle: undefined, photo: undefined })],
    ["who came by an invite link", "alice", BOB, CARL, `/api/trips/${TRIP}/invite-links`,
      (b, id) => { const j = b[0].joiners.find((u: any) => u.id === id); return { handle: j.handle, name: j.name, photo: j.avatarUrl, removed: j.removed }; },
      (id) => ({ handle: `u${id.slice(0, 4)}`, name: `D ${id.slice(0, 4)}`, photo: `p/${id}`, removed: false }), () => ({ handle: null, name: null, photo: null, removed: false })],
    ["the arrivals", "carl", BOB, ALICE, `/api/trips/${TRIP}/arrival-board`,
      (b, id) => { const m = b.board.find((u: any) => u.userId === id); return { handle: m.handle, flight: m.arrival?.label ?? null, when: Boolean(m.arrival?.time) }; },
      (id) => ({ handle: `h${id.slice(0, 4)}`, flight: `${id.slice(0, 4)} to Da Nang, SQ 173`, when: true }), () => ({ handle: null, flight: null, when: false })],
    ["who joined a route", "carl", BOB, ALICE, `/api/route-plans/${PLAN}/members`,
      (b, id) => { const m = b.members.find((u: any) => u.userId === id); return { name: m.displayName, photo: m.avatarUrl }; },
      (id) => ({ name: `D ${id.slice(0, 4)}`, photo: `p/${id}` }), () => ({ name: "Traveler", photo: null })],
    ["the attendance", "alice", BOB, CARL, `/api/trips/${TRIP}/geofence/attendance`,
      (b, id) => { const a = b.attendees.find((u: any) => u.userId === id); return { handle: a.handle, name: a.name, photo: a.avatarUrl, status: a.statusLabel }; },
      (id) => ({ handle: `h${id.slice(0, 4)}`, name: id.slice(0, 4), photo: `p/${id}`, status: "Not checked in" }), () => ({ handle: "", name: "", photo: null, status: "Not checked in" })],
  ];
  function crew(): State {
    const s = baseState();
    s.trip_members.push({ trip_id: TRIP, user_id: BOB, role: "member", status: "accepted" }, { trip_id: TRIP, user_id: EVE, role: "invited", status: "invited" });
    s.trip_join_requests.push({ ...s.trip_join_requests[0], id: "99999999-0000-4000-8000-000000000003", user_id: DORA });
    for (const p of s.profiles) Object.assign(p, { avatar_url: `p/${p.id}`, username: `u${p.id.slice(0, 4)}`, display_name: `D ${p.id.slice(0, 4)}` });
    return Object.assign(s, {
      profile_privacy_settings: s.profiles.map((p) => ({ user_id: p.id, show_real_name: true })),
      trip_invite_links: [{ id: LINK, trip_id: TRIP, token: "t", use_count: 2, max_uses: null, expires_at: null, created_at: "2026-10-01T00:00:00Z", revoked_at: null }],
      trip_activity_log: [BOB, CARL].map((actor_id) => ({ trip_id: TRIP, actor_id, event_type: "joined_via_invite_link", metadata: { linkId: LINK } })),
      route_plans: [{ id: PLAN, owner_user_id: ALICE, trip_id: TRIP }],
      route_plan_members: [ALICE, BOB, CARL].map((user_id) => ({ route_plan_id: PLAN, user_id, joined_at: "2026-10-01T00:00:00Z" })),
      feature_flags: [{ flag: "plan_geofence_enabled", enabled: true }],
      plan_geofences: [{ id: "g", trip_id: TRIP, check_in_radius_m: 100 }],
      trip_reservations: [ALICE, BOB].map((user_id) => ({ id: `f${user_id.slice(1)}`, trip_id: TRIP, user_id, creator_id: user_id, type: "flight", title: `${user_id.slice(0, 4)} to Da Nang, SQ 173`, starts_at: "2026-10-05T10:00:00Z", ends_at: "2026-10-05T14:20:00Z", status: "confirmed" })),
    });
  }
  const id = { alice: ALICE, carl: CARL };

  for (const [name, viewer, other, control, path, row, named, bare] of DOORS) {
    // A co-host answers requests to join. The organizer is not offered one across a block of theirs (tripPlaceDecisions.db.test.ts).
    const crewAt = () => { const s = crew(); if (path.endsWith("/join-requests")) s.trip_members.find((m: any) => m.trip_id === TRIP && m.user_id === CARL)!.role = "co_host"; return s; };
    it(`${name}: everybody is named without a block (control)`, async () => {
      await withServer(crewAt(), new Set(), async (port) => {
        const r = await call(port, "GET", path, viewer);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.deepEqual([row(r.body, other), row(r.body, control)], [named(other), named(control)]);
      });
    });
    for (const [who, by, whom] of [["the viewer blocked them", id[viewer], other], ["they blocked the viewer", other, id[viewer]]] as const) it(`${name}: ${who}`, async () => {
      await withServer(Object.assign(crewAt(), { blocks: [{ blocker_id: by, blocked_id: whom }] }), new Set(), async (port) => {
        const r = await call(port, "GET", path, viewer);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.deepEqual([row(r.body, other), row(r.body, control)], [bare(other), named(control)]);
      });
    });
    it(`${name}: blocks that cannot be read name nobody else, and keep every row`, async () => {
      await withServer(crewAt(), new Set(["blocks:list"]), async (port) => {
        const r = await call(port, "GET", path, viewer);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.deepEqual([row(r.body, other), row(r.body, control)], [bare(other), bare(control)]);
      });
    });
  }

  it("an arrival left out across a block is not called a missing booking", async () => {
    const note = async (over: Partial<State>, down: string[] = []) => {
      let said: unknown;
      await withServer(Object.assign(crew(), over), new Set(down), async (port) => { said = (await call(port, "GET", `/api/trips/${TRIP}/arrival-board`, "carl")).body.note; });
      return said;
    };
    const flights = crew().trip_reservations, carls = { ...flights[0], id: "f-carl", user_id: CARL, creator_id: CARL };
    const blocks = [{ blocker_id: BOB, blocked_id: CARL }];
    assert.equal(await note({ blocks, trip_reservations: [...flights, carls] }), null, "everybody he may see has a flight");
    assert.equal(await note({ trip_reservations: [...flights, carls] }, ["blocks:list"]), null, "nobody else can be checked");
    assert.match(String(await note({ blocks })), /^Add flight reservations/, "his own is missing");
    assert.match(String(await note({ blocks, trip_reservations: [flights[1], carls] })), /^Add flight reservations/, "and so is one he would see");
  });

  it("a route still names the caller when blocks cannot be read", async () => {
    await withServer(crew(), new Set(["blocks:list"]), async (port) => {
      const r = await call(port, "GET", `/api/route-plans/${PLAN}/members`, "carl");
      assert.equal(r.body.members.find((m: any) => m.userId === CARL).displayName, `D ${CARL.slice(0, 4)}`);
    });
  });

  it("the members: who follows whom is not said across a block, nor when it could not be read (null, never false)", async () => {
    const follows = (): State => Object.assign(crew(), { user_follows: [[CARL, BOB], [BOB, CARL], [ALICE, CARL]].map(([follower_id, following_id]) => ({ follower_id, following_id })) });
    const block = (blocker_id: string, blocked_id: string) => ({ blocks: [{ blocker_id, blocked_id }] });
    const KNOWN = { [BOB]: [true, true], [ALICE]: [true, false] }, HIDDEN = { [BOB]: [null, null], [ALICE]: [true, false] };
    const cases: ReadonlyArray<readonly [string, Row, string[], Record<string, Array<boolean | null>>]> = [
      ["no block (control)", {}, [], KNOWN],
      ["the viewer blocked them", block(CARL, BOB), [], HIDDEN],
      ["they blocked the viewer", block(BOB, CARL), [], HIDDEN],
      ["blocks that cannot be read", {}, ["blocks:list"], { [BOB]: [null, null], [ALICE]: [null, null] }],
      ["who follows the viewer cannot be read", {}, ["user_follows:list@following_id"], { [BOB]: [null, true], [ALICE]: [null, false] }],
      ["whom the viewer follows cannot be read", {}, ["user_follows:list@follower_id"], { [BOB]: [true, null], [ALICE]: [true, null] }],
    ];
    for (const [why, over, fail, want] of cases) await withServer(Object.assign(follows(), over), new Set(fail), async (port) => {
      const r = await call(port, "GET", `/api/trips/${TRIP}/members`, "carl");
      assert.equal(r.status, 200, JSON.stringify(r.body));
      for (const [who, flags] of Object.entries(want)) {
        const m = r.body.members.find((u: any) => u.id === who);
        assert.deepEqual([m.followsYou, m.youFollow], flags, `${why}: ${who}`);
      }
    });
  });

  it("the members: a block with the trip's owner is answered as the trip itself is, also when the owner has no row", async () => {
    for (const [blocker_id, blocked_id] of [[ALICE, CARL], [CARL, ALICE]]) for (const ownerRow of [true, false]) {
      const s = Object.assign(crew(), { blocks: [{ blocker_id, blocked_id }] });
      if (!ownerRow) s.trip_members = s.trip_members.filter((m) => m.user_id === CARL);
      await withServer(s, new Set(), async (port) => {
        const [trip, members] = [await call(port, "GET", `/api/trips/${TRIP}`, "carl"), await call(port, "GET", `/api/trips/${TRIP}/members`, "carl")];
        assert.deepEqual([members.status, members.body.error, members.body.message], [404, "not_found", "Trip not found"]);
        if (ownerRow && blocker_id === ALICE) assert.deepEqual([trip.status, trip.body.error], [404, "not_found"]);
      });
    }
  });

  it("the members: when it cannot be read whose trip it is, nobody is listed", async () => {
    await withServer(crew(), new Set(["trips:one"]), async (port) => {
      const r = await call(port, "GET", `/api/trips/${TRIP}/members`, "carl");
      assert.deepEqual([r.status, r.body.error, r.body.members], [500, "db_error", undefined]);
    });
  });

  it("the invitations of a trip whose owner is across a block are not listed; unread blocks are a 503", async () => {
    const invited = (over: Row = {}) => { const s = Object.assign(crew(), over); s.trip_members = [{ trip_id: TRIP, user_id: BOB, role: "invited", status: "invited" }]; return s; };
    for (const [s, fail, status, titles] of [[invited(), [], 200, ["Lisbon"]], [invited({ blocks: [{ blocker_id: ALICE, blocked_id: BOB }] }), [], 200, []],
      [invited({ blocks: [{ blocker_id: BOB, blocked_id: ALICE }] }), [], 200, []], [invited(), ["blocks:list"], 503, undefined]] as const) {
      await withServer(s, new Set(fail), async (port) => {
        const r = await call(port, "GET", "/api/trips/invites", "bob");
        assert.deepEqual([r.status, r.body.invites?.map((i: any) => i.tripTitle)], [status, titles], JSON.stringify(r.body));
      });
    }
  });
});
