/**
 * The seat in the voice room of an event ends with the place at the event.
 *
 * The real event routes, the real call store and the real join rule run over a small database. Only the call provider is
 * a fake: a list of who is connected.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/eventCallDeparture.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { invalidateFlagsCache } from "../compass/flags.js";
import { makeCallGateway } from "../lib/calls/callGatewayAdapter.js";
import { reconcileWebhookEvent, sweepOpenSessions, type RoomAdminPort } from "../lib/calls/callReconciler.js";
import { makeCallStore } from "../lib/calls/callStoreAdapter.js";
import { endEventCallSeats, eventCallEffects } from "../lib/calls/eventCallDeparture.js";
import { applyEventModeration } from "../lib/eventModerationClaim.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { ANA, BEN, CAM, DAN, JOINED, world, type Row, type World } from "./helpers/circleWorld.js";
import { installEventManagerRpc } from "./helpers/eventManagerRpc.js";

const EVENT = "00000001-2222-4222-8222-222222222222", ROOM = "room", NOW = Date.now(), at = (ms: number) => new Date(NOW + ms).toISOString();

/** Ana's event with a live room. Ben and Cam go to it, Dan is its moderator, and all four are connected. */
function live(over: Parameters<typeof world>[0] = {}, event: Row = {}) {
  const w = world({ ...over, rpc: (name, args) => {
    if (name !== "end_empty_group_call") return over.rpc?.(name, args) ?? { data: null, error: { code: "PGRST202", message: "no function" } };
    const call = w.tables.call_sessions!.find((s) => s.id === args.p_call)!, empty = !w.tables.call_participants!.some((p) => p.status === "joined");
    if (empty) Object.assign(call, { status: "ended", ended_at: args.p_ended });
    return { data: empty, error: null };
  } });
  Object.assign(w.tables, {
    feature_flags: [{ flag: "events_enabled", enabled: true }, { flag: "events_trust_gates_enabled", enabled: false }],
    events: [{ id: EVENT, host_id: ANA, circle_id: null, trip_id: null, title: "Dinner", visibility: "public", state: "open", starts_at: at(3_600_000), chat_thread_id: null, verified_only: false, trust_score_min: null, age_min: null, age_max: null, updated_at: JOINED, created_at: JOINED, ...event }],
    event_rsvps: [BEN, CAM].map((user_id) => ({ event_id: EVENT, user_id, status: "going" })),
    event_roles: [{ event_id: EVENT, user_id: DAN, role: "moderator" }],
    event_attendees: [], event_waitlist: [], event_cohosts: [], event_activity_log: [],
    call_sessions: [{ id: "c1", call_type: "group_voice", context_type: "event", context_id: EVENT, thread_id: null, room_name: ROOM, started_by: ANA, status: "active", started_at: at(-1000), connected_at: at(-1000), ended_at: null }],
    call_participants: [[ANA, "host"], [BEN, "speaker"], [CAM, "listener"], [DAN, "cohost"]].map(([user_id, role]) => ({ call_id: "c1", user_id, role, status: "joined", joined_at: at(-1000), join_id: `join-${user_id}`, join_id_required: true })),
  });
  const connected = new Set([ANA, BEN, CAM, DAN]);
  const provider = { down: false, asked: 0 };
  const rooms: RoomAdminPort = {
    endRoom: async () => { connected.clear(); },
    listParticipantIds: async () => { provider.asked += 1; if (provider.down) throw new Error("provider down"); return [...connected]; },
    removeParticipant: async (room, id) => { assert.equal(room, ROOM); if (provider.down) throw new Error("provider down"); connected.delete(id); },
  };
  const seat = (id: string) => w.tables.call_participants!.find((p) => p.user_id === id)!.status as string;
  return { w, rooms, provider, connected, seat, store: makeCallStore(w.sc) };
}
type Live = ReturnType<typeof live>;
const sweep = (l: Live) => sweepOpenSessions(l.store, l.rooms, NOW);
const joins = (l: Live, identity: string) => reconcileWebhookEvent(l.store, l.rooms, { event: "participant_joined", room: { name: ROOM }, participant: { identity } }, at(0));
const leavesList = (w: World, id: string) => { w.tables.event_rsvps = w.tables.event_rsvps!.filter((r) => r.user_id !== id); };
const names = (l: Live) => [...l.connected].sort();

describe("the sweep and the join signal ask whether the event is still open to a connected person", () => {
  it("the sweep takes out who is no longer at the event, and nobody else", async () => {
    const l = live();
    await sweep(l);
    assert.deepEqual([names(l), l.provider.asked], [[ANA, BEN, CAM, DAN], 0], "with everybody at the event the provider is not asked");
    leavesList(l.w, BEN);
    await sweep(l);
    assert.deepEqual(names(l), [ANA, CAM, DAN]);
  });

  it("a token from before does not let a removed attendee connect again", async () => {
    const l = live();
    await joins(l, BEN);
    assert.ok(l.connected.has(BEN));
    leavesList(l.w, BEN);
    await joins(l, BEN);
    assert.deepEqual(names(l), [ANA, CAM, DAN]);
  });

  it("the answer is the one the join gives: a ban, a block with the host, a withdrawn answer and a cancelled event", async () => {
    const changes: Array<[string, (w: World) => void, string[]]> = [
      ["maybe", (w) => { w.tables.event_rsvps![0]!.status = "maybe"; }, [ANA, BEN, CAM, DAN]],
      ["interested", (w) => { w.tables.event_rsvps![0]!.status = "interested"; }, [ANA, CAM, DAN]],
      ["banned", (w) => { w.tables.event_roles!.push({ event_id: EVENT, user_id: BEN, role: "banned" }); }, [ANA, CAM, DAN]],
      ["blocked", (w) => { w.block(ANA, BEN); }, [ANA, CAM, DAN]],
      ["no longer a moderator", (w) => { w.tables.event_roles = []; }, [ANA, BEN, CAM]],
      ["cancelled", (w) => { w.tables.events![0]!.state = "cancelled"; }, [ANA, DAN]],
      ["postponed", (w) => { w.tables.events![0]!.state = "draft"; }, [ANA, DAN]],
      ["gone", (w) => { w.tables.events = []; }, []],
    ];
    for (const [what, change, stay] of changes) {
      const l = live();
      change(l.w);
      const rule = makeCallGateway(l.w.sc), admitted: string[] = [];
      for (const id of [ANA, BEN, CAM, DAN]) if (await rule.eventRoomIneligibility(EVENT, id) === null) admitted.push(id);
      await sweep(l);
      assert.deepEqual([admitted, names(l)], [stay, stay], what);
    }
  });

  it("nobody is taken out on an answer that could not be read", async () => {
    for (const table of ["events", "event_rsvps", "event_roles", "blocks", "feature_flags"]) {
      let unread = false;
      const l = live({ fail: (op) => unread && op.table === table && op.kind === "select" });
      unread = true;
      await sweep(l);
      assert.deepEqual([names(l), l.provider.asked], [[ANA, BEN, CAM, DAN], 0], table);
      if (table !== "blocks") await assert.rejects(joins(l, BEN), `${table}: the provider sends the signal again`);
      assert.ok(l.connected.has(BEN), table);
    }
  });

  it("an unread switch does not run the trust gates against somebody in the room", async () => {
    let from = Infinity;
    const l = live({ fail: (op) => op.table === "feature_flags" && op.n >= from }, { trust_score_min: 99 });
    await sweep(l);
    assert.equal(names(l).length, 4, "the switch is off");
    from = 1;
    await sweep(l);
    assert.equal(names(l).length, 4, "the switch is unread");
    from = Infinity; l.w.tables.feature_flags![1]!.enabled = true;
    await sweep(l);
    assert.deepEqual(names(l), [ANA, DAN], "the switch is on, and the join refuses them too");
  });
});

let server: http.Server, base = "";
before(async () => {
  const app = express(), log = { error() {}, warn() {}, info() {}, debug() {} };
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = log; next(); });
  app.use((await import("../routes/events.js")).default);
  app.use((err: any, _req: any, res: any, _next: any) => { res.status(err.status ?? 500).json({ error: err.code ?? "internal", message: err.message }); });
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
const effects = { ...eventCallEffects };
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); Object.assign(eventCallEffects, effects); });

async function request(l: Live, who: string, method: string, path: string, body?: Row) {
  eventCallEffects.rooms = () => l.rooms;
  l.w.as(who); installEventManagerRpc(l.w.sc, who); _setTestClient(l.w.sc, true); _setTestServiceClient(l.w.sc); invalidateFlagsCache();
  const r = await fetch(`${base}/events/${EVENT}${path}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() as Row };
}

/** Everything that ends Ben's place at the event. */
const EXITS: Array<[string, string, string, string, Row?]> = [
  ["the host removes them", ANA, "DELETE", `/attendees/${BEN}`],
  ["the host changes their answer", ANA, "PATCH", `/attendees/${BEN}/status`, { status: "cant_go" }],
  ["the host bans them", ANA, "POST", "/roles", { userId: BEN, role: "banned" }],
  ["a moderator blocks them", DAN, "POST", `/block-user/${BEN}`],
  ["they withdraw the answer", BEN, "DELETE", "/rsvp"],
  ["they leave", BEN, "POST", "/leave"],
  ["they answer no", BEN, "POST", "/rsvp", { status: "cant_go" }],
  ["they are only interested", BEN, "POST", "/rsvp", { status: "interested" }],
];

describe("the change of the event ends the seat in its call", () => {
  for (const [what, who, method, path, body] of EXITS) {
    it(what, async () => {
      const l = live();
      const r = await request(l, who, method, path, body);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([BEN, ANA, CAM, DAN].map(l.seat), ["left", "joined", "joined", "joined"]);
      assert.deepEqual(names(l), [ANA, CAM, DAN]);
    });
  }

  for (const [what, to, activityAction] of [["cancelled", "cancelled", "admin_cancel"], ["put back to a draft", "draft", "admin_restore"], ["archived", "archived", "admin_remove"]] as const) {
    it(`${what} by a moderator of the platform: only the staff of the event stay`, async () => {
      const l = live();
      eventCallEffects.rooms = () => l.rooms;
      const done = await applyEventModeration(l.w.sc, null, { id: EVENT, state: "open", title: "Dinner" }, {
        changes: {}, stateDecision: { allowed: true, from: "open", to }, now: at(0), activityAction,
        writeActivity: async () => ({ data: [{ id: "log" }], error: null }), writeAudit: async () => ({ error: null }),
      });
      assert.deepEqual([done.outcome, l.w.tables.events![0]!.state, names(l)], ["applied", to, [ANA, DAN]]);
    });
  }

  it("somebody who left the call may still be connected on another device", async () => {
    const l = live();
    l.w.tables.call_participants!.find((p) => p.user_id === BEN)!.status = "left";
    await request(l, ANA, "DELETE", `/attendees/${BEN}`);
    assert.deepEqual(names(l), [ANA, CAM, DAN]);
  });

  it("a moderator who is taken off the list of attendees keeps the seat", async () => {
    const l = live();
    l.w.tables.event_rsvps!.push({ event_id: EVENT, user_id: DAN, status: "going" });
    assert.equal((await request(l, ANA, "DELETE", `/attendees/${DAN}`)).status, 200);
    assert.deepEqual([l.seat(DAN), names(l)], ["joined", [ANA, BEN, CAM, DAN]]);
  });

  it("without the call provider the removal stands, and the sweep finishes it", async () => {
    const l = live();
    l.provider.down = true;
    const r = await request(l, ANA, "DELETE", `/attendees/${BEN}`);
    assert.deepEqual([r.status, r.body, l.w.tables.event_rsvps!.map((x) => x.user_id)], [200, { ok: true }, [CAM]]);
    assert.deepEqual([l.seat(BEN), l.connected.has(BEN)], ["left", true]);
    await sweep(l);
    assert.ok(l.connected.has(BEN), "the provider is still down");
    l.provider.down = false;
    await sweep(l);
    assert.deepEqual(names(l), [ANA, CAM, DAN]);
  });

  it("a provider that does not answer does not hold up the removal", async () => {
    const l = live();
    l.rooms.removeParticipant = () => new Promise(() => {});
    eventCallEffects.waitMs = 20;
    try { assert.equal((await request(l, ANA, "DELETE", `/attendees/${BEN}`)).status, 200); } finally { eventCallEffects.waitMs = effects.waitMs; }
  });

  it("an answer that cannot be read ends no seat, and the call of the last one out is not closed while they may be connected", async () => {
    let unread = false;
    const l = live({ fail: (op) => unread && op.table === "event_rsvps" });
    eventCallEffects.rooms = () => l.rooms;
    unread = true;
    await assert.rejects(endEventCallSeats(l.w.sc, EVENT, null));
    assert.deepEqual([l.seat(BEN), names(l).length], ["joined", 4]);
    unread = false; l.w.tables.events = []; l.provider.down = true;
    await assert.rejects(endEventCallSeats(l.w.sc, EVENT, null), /provider down/);
    assert.equal(l.w.tables.call_sessions![0]!.status, "active", "the sweep looks into open calls only");
    l.provider.down = false;
    await endEventCallSeats(l.w.sc, EVENT, null);
    assert.deepEqual([l.w.tables.call_sessions![0]!.status, names(l)], ["ended", []]);
  });

  for (const [what, method, path] of [["cancelled", "POST", "/cancel"], ["postponed", "POST", "/postpone"], ["deleted", "DELETE", ""], ["archived", "POST", "/archive"]] as const) {
    it(`${what}: only the staff of the event stay`, async () => {
      const l = live();
      const r = await request(l, ANA, method, path, {});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([ANA, BEN, CAM, DAN].map(l.seat), ["joined", "left", "left", "joined"]);
    });
  }
});
