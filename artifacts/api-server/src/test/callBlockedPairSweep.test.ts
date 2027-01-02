/**
 * A direct or Rent-a-Buddy call ends with a block, also when the block itself could not end it, and a token from before
 * the block opens it to nobody.
 *
 * The real sweep, join signal, call store and block rule run over a small database. Only the call provider is a fake.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/callBlockedPairSweep.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { reconcileWebhookEvent, type RoomAdminPort } from "../lib/calls/callReconciler.js";
import { forceEndDirectCallsBetween } from "../lib/calls/callSignaling.js";
import { makeCallStore } from "../lib/calls/callStoreAdapter.js";
import { runCallSweep } from "../lib/callSweepScheduler.js";
import { subscribe } from "../lib/telegraphEvents.js";
import { ANA, BEN, CAM, world, type Row } from "./helpers/circleWorld.js";

const ROOM = "room", NOW = Date.now(), at = (ms: number) => new Date(NOW + ms).toISOString();

/** Ana called Ben. `unread` names a table whose reads fail while it is set. */
function call(context: "telegraph_dm" | "rent_a_buddy" = "telegraph_dm", status = "active") {
  const reads: { unread: string | null } = { unread: null };
  const w = world({ fail: (op) => op.kind === "select" && op.table === reads.unread });
  Object.assign(w.tables, {
    call_sessions: [{ id: "c1", call_type: "voice", context_type: context, context_id: "x", thread_id: "chat", room_name: ROOM, started_by: ANA, status, started_at: at(-1000), connected_at: status === "active" ? at(-1000) : null, ended_at: null }],
    call_participants: [[ANA, "joined"], [BEN, status === "active" ? "joined" : "ringing"]].map(([user_id, seat]) => ({ call_id: "c1", user_id, role: "caller", status: seat })),
    rent_buddy_bookings: [{ id: "x", telegraph_thread_id: "chat", traveler_id: ANA, buddy_id: "p", status: "cancelled" }],
    messages: [],
  });
  const connected = new Set([ANA, BEN]), provider = { down: false };
  const admin: RoomAdminPort = { endRoom: async (room) => { assert.equal(room, ROOM); if (provider.down) throw new Error("provider down"); connected.clear(); } };
  const store = makeCallStore(w.sc), session = () => w.tables.call_sessions![0] as Row;
  return {
    w, reads, provider, connected, session,
    /** The block hook of the route, with the calls unreadable. */
    async blockThatEndsNothing(by = ANA, whom = BEN) {
      w.block(by, whom);
      reads.unread = "call_sessions"; await forceEndDirectCallsBetween(w.sc, admin, by, whom); reads.unread = null;
      assert.deepEqual([session().status, connected.size], [status, 2], "the call is still up across the block");
    },
    sweep: () => runCallSweep({ client: w.sc, admin, nowMs: NOW }),
    joins: async (identity: string) => { connected.add(identity); await reconcileWebhookEvent(store, admin, { event: "participant_joined", room: { name: ROOM }, participant: { identity } }, at(0)); },
  };
}

describe("the sweep finishes a call that a block did not end", () => {
  for (const context of ["telegraph_dm", "rent_a_buddy"] as const) for (const [status, end, type] of [["active", "ended", "call.ended"], ["ringing", "canceled", "call.canceled"]] as const) {
    it(`${context}, ${status}: ended by whichever side blocked, and both hear only of a hang-up`, async () => {
      for (const [by, whom] of [[ANA, BEN], [BEN, ANA]] as const) {
        const c = call(context, status), heard: Array<[string, any]> = [];
        await c.blockThatEndsNothing(by, whom);
        const stop = [ANA, BEN].map((id) => subscribe(id, (e: any) => heard.push([id, e])));
        try { await c.sweep(); } finally { stop.forEach((f) => f()); }
        assert.deepEqual([c.session().status, c.connected.size], [end, 0]);
        assert.deepEqual(heard.map(([id, e]) => [id, e.type, e.payload.session.status]), [[ANA, type, end], [BEN, type, end]]);
        assert.doesNotMatch(JSON.stringify(heard), /block/i);
      }
    });
  }

  it("without a block between the two the call goes on, also over a cancelled booking or a block with somebody else", async () => {
    const c = call("rent_a_buddy");
    c.w.block(CAM, BEN);
    await c.sweep();
    assert.deepEqual([c.session().status, c.connected.size], ["active", 2]);
  });

  it("a block or a list of participants that cannot be read ends nobody's call, and the next sweep does", async () => {
    for (const table of ["blocks", "call_participants"]) {
      const c = call();
      await c.blockThatEndsNothing();
      c.reads.unread = table;
      await c.sweep();
      assert.deepEqual([c.session().status, c.connected.size], ["active", 2], table);
      c.reads.unread = null;
      await c.sweep();
      assert.deepEqual([c.session().status, c.connected.size], ["ended", 0], table);
    }
  });
});

describe("a token from before the block", () => {
  it("opens a call that is still up to neither of the two", async () => {
    const c = call();
    await c.blockThatEndsNothing();
    await c.joins(BEN);
    assert.deepEqual([c.session().status, c.connected.size], ["ended", 0]);
  });

  it("does not reopen the room of a call that ended", async () => {
    const c = call(), before = () => structuredClone(c.w.tables.call_participants);
    Object.assign(c.session(), { status: "ended", ended_at: at(-10) }); c.w.tables.call_participants![1]!.status = "left";
    const seats = before();
    c.connected.clear();
    await c.joins(BEN);
    assert.deepEqual([c.connected.size, before()], [0, seats], "nobody is connected, and the seat is not taken again");
  });

  it("is refused later when the provider cannot close the room now: the signal is not taken as done", async () => {
    const c = call();
    Object.assign(c.session(), { status: "ended", ended_at: at(-10) });
    c.provider.down = true;
    await assert.rejects(c.joins(BEN), /provider down/);
  });

  it("an unread block keeps the join, and asks for the signal again", async () => {
    const c = call("telegraph_dm", "ringing");
    c.w.block(ANA, BEN);
    c.reads.unread = "blocks";
    await assert.rejects(c.joins(BEN));
    assert.deepEqual([c.session().status, c.connected.size, c.w.tables.call_participants![1]!.status], ["active", 2, "joined"]);
  });
});
