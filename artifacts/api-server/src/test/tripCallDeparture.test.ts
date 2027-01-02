/**
 * D18-2: the seat in the crew call ends with the place on the trip.
 * Run: node --import tsx/esm --test src/test/tripCallDeparture.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { endTripCallSeat, tripCallEffects } from "../lib/calls/tripCallDeparture.js";
import { makeCallStore } from "../lib/calls/callStoreAdapter.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { ANA, BEN, CAM, JOINED, world as people } from "./helpers/circleWorld.js";
import { makeClient } from "./highlightRouteHarness.js";

const NOW = "2026-12-22T10:00:00.000Z";
function world(seat: { status: string; joinId?: string | null } | null, { open = true, others = 1 } = {}) {
  const log: string[] = [];
  const session = { id: "c1", roomName: "room", callType: "group_voice", contextType: "trip_crew", contextId: "t1", status: "active", version: 1, startedAt: NOW, expiresAt: "2026-12-22T12:00:00.000Z" };
  const store: any = new Proxy({
    findOpenGroupSession: async () => (open ? session : null),
    getParticipant: async () => seat && { userId: "ben", ...seat },
    markParticipantLeft: async (...a: unknown[]) => { log.push(`left ${a.join(" ")}`); if (seat) seat.status = "left"; return true; },
    listParticipants: async () => [{ userId: "ben", status: "left" }, ...Array.from({ length: others }, (_, i) => ({ userId: `p${i}`, status: "joined" }))],
    countActiveParticipants: async () => others, countJoined: async () => others,
    getSession: async () => session,
    applyTransition: async (_id: string, _from: string, _to: string, _patch: unknown, onlyIfEmpty: boolean) => { assert.equal(onlyIfEmpty, true); return others === 0; },
  }, { get: (t: any, k) => t[k] ?? (async (...a: unknown[]) => { log.push(String(k)); void a; return true; }) });
  const rooms: any = { endRoom: async () => { log.push("endRoom"); }, removeParticipant: async (r: string, u: string) => { log.push(`out ${r} ${u}`); } };
  return { log, store, rooms };
}
const end = (w: ReturnType<typeof world>, rooms: any = w.rooms) => endTripCallSeat({} as never, "t1", "ben", { store: w.store, rooms, now: NOW });

it("a joined person leaves the call and the room, by the join they had", async () => {
  const w = world({ status: "joined", joinId: "j1" });
  assert.equal(await end(w), "ended");
  assert.deepEqual(w.log.slice(0, 2), [`left c1 ben ${NOW} j1`, "out room ben"]);
  assert.ok(!w.log.includes("endRoom"), "the others keep talking");
});
it("somebody who left the call may still be connected on another device", async () => {
  const w = world({ status: "left" });
  assert.equal(await end(w), "ended");
  assert.equal(w.log[0], "out room ben");
});
it("no open call, or never in it: nothing is done", async () => {
  for (const w of [world({ status: "joined" }, { open: false }), world(null), world({ status: "removed" })]) {
    assert.equal(await end(w), "none");
    assert.deepEqual(w.log, []);
  }
});
it("a room that cannot be reached is an error the caller can report, after the seat ended", async () => {
  const w = world({ status: "joined", joinId: "j1" });
  w.rooms.removeParticipant = async () => { throw new Error("provider down"); };
  await assert.rejects(end(w), /provider down/);
  assert.match(w.log[0]!, /^left/);
});
it("without a provider only the seat ends", async () => {
  const w = world({ status: "joined", joinId: "j1" });
  assert.equal(await end(w, null), "ended");
  assert.ok(!w.log.some((l) => l.startsWith("out")));
});
it("the last one out closes the call", async () => {
  const w = world({ status: "joined", joinId: "j1" }, { others: 0 });
  assert.equal(await end(w), "ended");
  assert.ok(w.log.includes("endRoom"));
});
it("who has a place on the trip: accepted people and the organizer, and an unreadable answer is an error", async () => {
  const rows = { trips: [{ id: "t1", owner_id: "ana" }], trip_members: [["ben", "member", "accepted"], ["cam", "member", "left"], ["dee", "invited", "accepted"], ["eve", "viewer", "accepted"]].map(([user_id, role, status]) => ({ trip_id: "t1", user_id, role, status })) };
  const read = (opts?: object) => makeCallStore(makeClient(rows, opts) as never).readTripPlaces!("t1", ["ana", "ben", "cam", "dee", "eve", "zed"]);
  assert.deepEqual([...await read()].sort(), ["ana", "ben", "eve"]);
  for (const table of ["trips", "trip_members"]) await assert.rejects(read({ errors: { [table]: { message: "down" } } }));
});

describe("the organizer takes somebody off the trip: the real route and call store, with a provider that lists who is connected", () => {
  const TRIP = "00000001-2222-4222-8222-222222222222", ROOM = "room";
  /** Ana's trip with a live call. Ben and Cam are on it, and all three are connected. */
  function live(over: Parameters<typeof people>[0] = {}) {
    const w = people({ ...over, rpc: (name, args) => {
      if (name !== "end_empty_group_call") return over.rpc?.(name, args) ?? { data: null, error: { code: "PGRST202", message: "no function" } };
      return { data: !w.tables.call_participants!.some((p) => p.status === "joined"), error: null };
    } });
    Object.assign(w.tables, {
      feature_flags: [], trips: [{ id: TRIP, owner_id: ANA, status: "planning" }],
      trip_members: [[ANA, "owner"], [BEN, "member"], [CAM, "member"]].map(([user_id, role]) => ({ trip_id: TRIP, user_id, role, status: "accepted", created_at: JOINED })),
      call_sessions: [{ id: "c1", call_type: "group_voice", context_type: "trip_crew", context_id: TRIP, thread_id: null, room_name: ROOM, started_by: ANA, status: "active", started_at: JOINED, connected_at: JOINED, ended_at: null }],
      call_participants: [ANA, BEN, CAM].map((user_id) => ({ call_id: "c1", user_id, role: "speaker", status: "joined", joined_at: JOINED, join_id: `join-${user_id}` })),
    });
    const connected = new Set([ANA, BEN, CAM]);
    const rooms: any = { endRoom: async () => { connected.clear(); }, removeParticipant: async (room: string, id: string) => { assert.equal(room, ROOM); connected.delete(id); } };
    const place = (id: string) => w.tables.trip_members!.some((m) => m.user_id === id);
    return { w, rooms, connected, place, seat: (id: string) => w.tables.call_participants!.find((p) => p.user_id === id)!.status as string };
  }
  let server: http.Server, base = "";
  before(async () => {
    const app = express(); app.use(express.json());
    app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    app.use((await import("../routes/trips.js")).default);
    await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  const effects = { ...tripCallEffects };
  after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); Object.assign(tripCallEffects, effects); });
  async function remove(l: ReturnType<typeof live>, id: string, who = ANA) {
    tripCallEffects.rooms = () => l.rooms; l.w.as(who); _setTestClient(l.w.sc, true); _setTestServiceClient(l.w.sc);
    const r = await fetch(`${base}/trips/${TRIP}/members/${id}`, { method: "DELETE", headers: { authorization: "Bearer t" }, signal: AbortSignal.timeout(5_000) });
    return { status: r.status, body: await r.json() as any };
  }

  it("they leave the call with their place, and the others keep talking", async () => {
    const l = live(), r = await remove(l, BEN);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([l.place(BEN), l.seat(BEN), [...l.connected]], [false, "left", [ANA, CAM]]);
    assert.equal(l.w.tables.call_sessions![0]!.status, "active");
  });
  it("a removal that is refused takes nobody out of the call", async () => {
    const l = live();
    assert.equal((await remove(l, BEN, CAM)).status, 403);
    assert.deepEqual([l.place(BEN), l.seat(BEN), l.connected.size], [true, "joined", 3]);
  });
  it("a provider that fails or does not answer holds up neither the removal nor the rest of it for long", async () => {
    for (const removeParticipant of [async () => { throw new Error("provider down"); }, () => new Promise<void>(() => {})]) {
      const l = live(); l.rooms.removeParticipant = removeParticipant; tripCallEffects.waitMs = 200;
      const from = Date.now(), r = await remove(l, BEN);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(Date.now() - from < 2_000);
      // The seat is free and the call is still open, so the sweep looks into it and disconnects them.
      assert.deepEqual([l.place(BEN), l.seat(BEN), l.w.tables.call_sessions![0]!.status], [false, "left", "active"]);
    }
    tripCallEffects.waitMs = effects.waitMs;
  });
  it("nobody is taken out when the place cannot be read, or when they were added back in between", async () => {
    let gone = false;
    const unread = live({ fail: (op) => { if (op.table === "trip_members" && op.kind === "delete") gone = true; return gone && op.table === "trip_members" && op.kind === "select"; } });
    assert.equal((await remove(unread, BEN)).status, 200);
    assert.deepEqual([unread.seat(BEN), unread.connected.size], ["joined", 3]);
    const back = live({ fail: (op) => {
      if (op.table === "trip_members" && op.kind === "select" && !back.place(BEN)) back.w.tables.trip_members!.push({ trip_id: TRIP, user_id: BEN, role: "member", status: "accepted", created_at: JOINED });
      return false;
    } });
    assert.equal((await remove(back, BEN)).status, 200);
    assert.deepEqual([back.seat(BEN), back.connected.size], ["joined", 3]);
  });
});
