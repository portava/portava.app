/**
 * A call that ended while the provider could not close its room is closed by a later sweep: until then the people in it
 * still hear each other, although the call is over everywhere else.
 *
 * The real sweep and call store run over a small database. Only the call provider is a fake.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/callEndedRoomRetry.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyEvent, type RoomAdminPort } from "../lib/calls/callReconciler.js";
import { makeCallStore } from "../lib/calls/callStoreAdapter.js";
import { runCallSweep } from "../lib/callSweepScheduler.js";
import { ANA, BEN, world } from "./helpers/circleWorld.js";

const NOW = Date.now(), MIN = 60_000, at = (ms: number) => new Date(NOW + ms).toISOString();

/** Rooms by name with the status of their call, all up at the provider. A null status is a room of somebody else's. */
function rooms(statuses: Record<string, string | null>, endedAt = at(-1000)) {
  const reads: { unread: boolean } = { unread: false };
  // The sweep reads the open calls first; `unread` fails only the look-up of the rooms that are up.
  let selects = 0;
  const w = world({ fail: (op) => op.kind === "select" && op.table === "call_sessions" && reads.unread && ++selects > 2 });
  Object.assign(w.tables, {
    call_sessions: Object.entries(statuses).filter(([, status]) => status).map(([room, status]) => ({
      id: `call-${room}`, call_type: "voice", context_type: "telegraph_dm", context_id: "chat", thread_id: "chat", room_name: room, started_by: ANA,
      status, started_at: at(-1000), connected_at: at(-1000), ended_at: status === "active" ? null : endedAt,
    })),
    call_participants: Object.keys(statuses).flatMap((room) => [ANA, BEN].map((user_id) => ({ call_id: `call-${room}`, user_id, role: "caller", status: "joined" }))),
    messages: [],
  });
  const up = new Set(Object.keys(statuses)), stuck = new Set<string>(), asked: string[] = [];
  let lists = 0;
  const admin: RoomAdminPort = {
    endRoom: async (room) => { asked.push(room); if (stuck.has(room)) throw new Error("provider down"); up.delete(room); },
    listRoomNames: async () => { lists++; return new Set(up); },
  };
  return {
    w, reads, up, stuck, asked, admin, lists: () => lists, store: makeCallStore(w.sc),
    sweep: () => { selects = 0; asked.length = 0; return runCallSweep({ client: w.sc, admin, nowMs: NOW }); },
  };
}

describe("the room of a call that is over", () => {
  it("is closed by the next sweep when the provider could not close it at the end of the call", async () => {
    const r = rooms({ room: "active" });
    r.stuck.add("room");
    const session = (await r.store.getSessionByRoom("room"))!;
    assert.equal(await applyEvent(r.store, r.admin, session, { type: "END" }, at(0)), true);
    assert.deepEqual([r.w.tables.call_sessions![0]!.status, r.up.size], ["ended", 1], "the call is over and its room is up");
    await r.sweep();
    assert.deepEqual([r.asked, r.up.size], [["room"], 1], "asked again, and still down");
    r.stuck.clear();
    await r.sweep();
    assert.deepEqual([r.asked, r.up.size], [["room"], 0]);
    await r.sweep();
    assert.deepEqual([r.asked, r.lists()], [[], 3], "a closed room is not asked for again, and each sweep lists the rooms once");
  });

  it("is closed whatever the outcome of the call and however long ago it was", async () => {
    const r = rooms({ a: "ended", b: "missed", c: "declined", d: "canceled", e: "failed" }, at(-600 * MIN));
    await r.sweep();
    assert.deepEqual([...r.up], []);
  });

  it("one that cannot be closed does not keep the others up", async () => {
    const r = rooms({ a: "ended", b: "ended" });
    r.stuck.add("a");
    await r.sweep();
    assert.deepEqual([...r.up], ["a"]);
  });

  it("finds it among many rooms", async () => {
    const r = rooms({ ...Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`x${i}`, null])), last: "ended" });
    await r.sweep();
    assert.deepEqual([r.asked, r.up.size], [["last"], 250]);
  });
});

describe("what the sweep leaves alone", () => {
  it("the room of an open call, and a room that belongs to no call here", async () => {
    const r = rooms({ open: "active", elsewhere: null });
    await r.sweep();
    assert.deepEqual([r.asked, r.up.size], [[], 2]);
  });

  it("every room while the calls cannot be read, or the provider does not list its rooms", async () => {
    const r = rooms({ room: "ended" });
    r.reads.unread = true;
    assert.ok(await r.sweep(), "the rest of the sweep counts as done");
    assert.deepEqual([r.asked, r.up.size], [[], 1]);
    r.reads.unread = false;
    const list = r.admin.listRoomNames;
    r.admin.listRoomNames = async () => { throw new Error("provider down"); };
    assert.ok(await r.sweep());
    assert.deepEqual([r.asked, r.up.size], [[], 1]);
    r.admin.listRoomNames = list;
    await r.sweep();
    assert.deepEqual([r.asked, r.up.size], [["room"], 0]);
  });
});
