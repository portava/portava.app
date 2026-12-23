/**
 * D18-2: the seat in the crew call ends with the place on the trip.
 * Run: node --import tsx/esm --test src/test/tripCallDeparture.test.ts
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { endTripCallSeat } from "../lib/calls/tripCallDeparture.js";
import { makeCallStore } from "../lib/calls/callStoreAdapter.js";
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
