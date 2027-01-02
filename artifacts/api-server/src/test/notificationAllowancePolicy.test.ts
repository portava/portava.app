/**
 * The shared allowance of discretionary pushes (retention upgrade R1): which pushes it limits, and what the senders do with
 * its answers. Without a database. The decision itself, with several sessions at once, is db/notificationAllowance.db.test.ts.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALLOWANCE_UNAVAILABLE, LATE_RESERVATION_MS, OFF_REMEMBERED_MS, SHARED_ALLOWANCE_FLAG, _forgetAllowanceSwitch, allowanceMayApply, allowanceOutcome, deliveryClassOf, directDeliveryKey, directPushKind,
  giveBackUnanswered, noticeDeliveryKey, pruneAllowance, settleAllowance, storedHold, takeAllowance,
} from "../lib/notificationAllowance.js";
import { _setTestFetch, type PushPayload, type PushResult } from "../lib/push.js";
import { sendPushWithRetry } from "../lib/pushWithRetry.js";
import { EVENT_BAND } from "../domain/telegraph/policies/attentionLadder.js";
import { TRIP_PUSH_EVENT_PROFILES } from "../domain/trips/policies/TripAttentionPolicy.js";
import { TEMPLATES } from "../services/notifications/NotificationTemplateService.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";

before(async () => { await awaitLoggerTransportReady(); }); // some cases stop the clock

const SRC = fileURLToPath(new URL("..", import.meta.url));
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (["test", "__tests__", "scripts"].includes(e.name) ? [] : sources(join(dir, e.name))) : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [join(dir, e.name)] : []);
const files = sources(SRC).map((path) => ({ path: relative(SRC, path), text: readFileSync(path, "utf8") }));
const TOKEN = "ExponentPushToken[a]";

describe("which pushes share the allowance", () => {
  it("every registered notice and every trip push is classified by name", () => {
    // The category is left out on purpose: a registered kind may not depend on what its producer says about itself.
    assert.ok(TEMPLATES.length > 100);
    assert.deepEqual(TEMPLATES.map((t) => t.eventType).filter((k) => deliveryClassOf(k) === "unclassified"), []);
    assert.deepEqual(Object.keys(TRIP_PUSH_EVENT_PROFILES).filter((k) => deliveryClassOf(k) === "unclassified"), []);
  });

  it("so is every kind written in a producer's own code", () => {
    const families = new Set(TEMPLATES.map((t) => t.eventType.split(".")[0]).filter((f) => f));
    const notices = new Set<string>(), pushes = new Set<string>();
    // A kind held in a constant counts as much as one written out, also when another file uses the constant.
    const constants = new Map<string, string>(), named = new Set<string>();
    for (const { text } of files) for (const m of text.matchAll(/\bconst ([A-Z][A-Z0-9_]*)(?::[^=\n]+)? = ["'`]([a-z_]+\.[a-z_.]+)["'`]/g)) constants.set(m[1]!, m[2]!);
    for (const { text } of files) {
      for (const m of text.matchAll(/eventType:\s*["'`]([a-z_]+\.[a-z_.]+)["'`]/g)) if (families.has(m[1]!.split(".")[0]!)) notices.add(m[1]!);
      for (const m of text.matchAll(/(?:eventType|event_type):\s*([A-Z][A-Z0-9_]*)\b/g)) if (constants.has(m[1]!)) { notices.add(constants.get(m[1]!)!); named.add(constants.get(m[1]!)!); }
      if (/sendPushWithRetry\(|sendTripPush\(/.test(text)) for (const m of text.matchAll(/\bdata:\s*\{[^{}]*?\btype:\s*["'`]([a-z_.]+)["'`]/g)) pushes.add(m[1]!);
    }
    assert.ok(notices.size > 40 && pushes.size > 8, `the scan found ${notices.size} notices and ${pushes.size} pushes`);
    for (const kind of ["layover.flight_changed", "trip.payment_pending", "compass.layover.opportunity"]) assert.ok(named.has(kind), `${kind} is found through its constant`);
    assert.deepEqual([...notices, ...pushes].filter((k) => deliveryClassOf(k) === "unclassified"), []);
  });

  it("nothing urgent, safety or personal is limited; recommendations, nudges, achievements and digests are", () => {
    for (const t of TEMPLATES) if (t.defaultPriority === "urgent" || t.category === "safe_return" || t.category === "admin") assert.equal(deliveryClassOf(t.eventType), t.eventType === "call.incoming" ? "personal" : "essential", t.eventType);
    for (const [kind, band] of Object.entries(EVENT_BAND)) if (band === "P0_SAFETY" || band === "P1_COORDINATION") assert.notEqual(deliveryClassOf(kind), "discretionary", kind);
    for (const kind of ["telegraph.message", "telegraph.mention", "trip.crew_message", "call.incoming", "trip.invite_received"]) assert.equal(deliveryClassOf(kind), "personal", kind);
    for (const kind of ["compass.notice.event_match", "compass.notice.anything_new", "compass.sense.anything_new", "compass.daily_brief", "trip_crew.availability_nudge", "event.review_prompt", "passport.stamp_earned", "digest.passport", "location.nearby_traveler", "pulse.new_post"]) {
      assert.equal(deliveryClassOf(kind), "discretionary", kind);
      // Saying something else about itself changes nothing.
      for (const category of ["safe_return", "admin", "telegraph", "safety"]) assert.equal(deliveryClassOf(` ${kind.toUpperCase()} `, category), "discretionary", `${kind} as ${category}`);
    }
    assert.equal(deliveryClassOf("compass.brand_new", "compass"), "discretionary", "a new Compass kind is limited until somebody decides otherwise");
    assert.equal(deliveryClassOf("brand.new", "trips"), "unclassified");
  });

  it("a Compass signal has the same class under both of its names", () => {
    const engine = files.filter((f) => /^compass\/Compass(Sense|Live|Notification)Engine\.ts$/.test(f.path)).map((f) => f.text).join("\n");
    const types = new Set([...engine.matchAll(/["'`]compass\.(?:sense|live)\.([a-z_]+)["'`]/g), ...engine.matchAll(/\btype: "([a-z_]+)" as /g)].map((m) => m[1]!));
    assert.ok(types.size >= 6 && types.has("live_arriving_early") && types.has("saved_event_starting"), [...types].join());
    for (const type of types) if (type !== "live_next_up" && type !== "live_ride_home") assert.equal(deliveryClassOf(`compass.live.${type}`), deliveryClassOf(`compass.sense.${type}`), type);
    assert.deepEqual(["live_arriving_early", "saved_event_starting", "free_time_block", "leave_earlier", "live_next_up", "live_ride_home"].map((t) => deliveryClassOf(`compass.live.${t}`)),
      ["discretionary", "discretionary", "discretionary", "essential", "essential", "essential"]);
  });

  it("no discretionary notice goes out on a channel that does not ask", () => {
    for (const t of TEMPLATES) if (deliveryClassOf(t.eventType) === "discretionary") assert.deepEqual(t.defaultChannels.filter((c: string) => c !== "in_app" && c !== "push"), [], t.eventType);
    for (const t of TEMPLATES) if (t.eventType.startsWith("digest.")) assert.deepEqual(t.defaultChannels, ["in_app"], t.eventType);
  });

  it("whatever reaches the push provider asks first", () => {
    const senders = files.filter(({ path, text }) => path !== "lib/push.ts" && /\bsendPushNotification\b\(|\bdoSend\(/.test(text.replace(/\/\/.*$/gm, ""))).map(({ path }) => path).sort();
    assert.deepEqual(senders, ["lib/pushRetryQueue.ts", "lib/pushWithRetry.ts", "services/notifications/NotificationRouter.ts", "services/passport/StampAwardEngine.ts"]);
    for (const { path, text } of files) if (senders.includes(path)) assert.match(text, /\btake(?:Allowance|ForRetry)\(/, path);
    assert.deepEqual(files.filter(({ text }) => text.includes("exp.host/--/api/v2/push/send")).map(({ path }) => path), ["lib/push.ts"]);
  });
});

describe("one unit is one notification to one person", () => {
  const push = (data: Record<string, unknown>): PushPayload => ({ title: "t", body: "b", data });
  it("has one name, whoever sends it", () => {
    assert.equal(noticeDeliveryKey("n1"), "notice:n1");
    const a = push({ type: "event_review_prompt", eventId: "e1" }), b = push({ type: "review_prompt", entityType: "event", entityId: "e1" });
    assert.equal(directDeliveryKey("u1", a, directPushKind(a)), directDeliveryKey("u1", b, directPushKind(b)), "the two paths that ask about one event");
    assert.notEqual(directDeliveryKey("u1", a, directPushKind(a)), directDeliveryKey("u2", a, directPushKind(a)));
    const trip = push({ type: "review_prompt", entityType: "trip", entityId: "e1" });
    assert.notEqual(directDeliveryKey("u1", trip, directPushKind(trip)), directDeliveryKey("u1", b, directPushKind(b)));
    assert.equal(directPushKind(push({ screen: "availability" })), "screen:availability");
    assert.notEqual(directDeliveryKey("u1", push({}), "x"), directDeliveryKey("u1", push({}), "x"), "nothing to name it by: each call is its own");
    assert.ok(directDeliveryKey("u".repeat(36), push({ entityId: "e".repeat(999) }), "k".repeat(999)).length < 300);
  });
  it("only a whole hold is carried into a retry", () => {
    assert.deepEqual(storedHold({ key: "k", holder: "h", more: 1 }), { key: "k", holder: "h" });
    for (const bad of [null, undefined, "x", {}, { key: "k" }, { key: 1, holder: "h" }]) assert.equal(storedHold(bad), null);
  });
  it("what the provider's answer means for it", () => {
    const B = "ExponentPushToken[b]";
    const said = (r: Partial<PushResult>, to = [TOKEN]) => allowanceOutcome(to, { sent: 0, errors: [], ...r } as PushResult);
    const gone = (token: string) => ({ token, error: "DeviceNotRegistered" }) as never;
    assert.equal(said({ sent: 1 }), "accepted");
    assert.equal(said({ sent: 1, errors: [gone(B)] }, [TOKEN, B]), "accepted", "one phone of two");
    assert.equal(said({ errors: [gone(TOKEN)] }), "not_delivered");
    assert.equal(said({ refusedStatus: 400 } as never), "not_delivered");
    assert.equal(said({ sent: 1, unconfirmed: true } as never), "uncertain");
    assert.equal(said({ retryable: true }), "not_delivered", "a clear refusal such as 429");
    assert.equal(said({ retryable: true, outcomeUnknown: true } as never), "uncertain");
    assert.equal(said({ retryable: true, acceptancePossible: true } as never), "uncertain");
    assert.equal(said({ sent: 1, retryable: true, retryTokens: [B] } as never, [TOKEN, B]), "accepted");
    assert.equal(said({ sent: 100, refusedTokens: [TOKEN] } as never), "not_delivered", "its request of a large send was refused");
  });
});

// A client that answers the switch and the two functions, and counts the calls.
type Reply = { data?: unknown; error?: unknown } | Error;
function client(state: boolean | null | "unreadable", replies: Reply[] = [], metadata = {}, queued: { data?: unknown; error?: unknown } = { data: [] }) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const db = {
    from: (table: string) => {
      let flag = "";
      const b: Record<string, unknown> = {};
      for (const m of ["select", "in", "is", "limit", "order", "gte", "not", "or"]) b[m] = () => b;
      b.eq = (column: string, v: string) => { if (column === "flag") flag = v; return b; };
      const answer = () => table !== "feature_flags" ? { data: null, error: null }
        : flag !== SHARED_ALLOWANCE_FLAG ? { data: { enabled: flag === "push_notifications_enabled" }, error: null }
          : state === "unreadable" ? { data: null, error: { message: "x" } } : { data: state === null ? null : { enabled: state, metadata }, error: null };
      b.maybeSingle = async () => answer();
      b.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(table === "feature_flags" ? answer() : table === "push_retry_queue" ? { data: null, error: null, ...queued } : { data: [], error: null }).then(ok, no);
      return b;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      const r = replies.shift() ?? { data: null, error: null };
      if (r instanceof Error) throw r;
      return { data: null, error: null, ...r };
    },
  };
  return { db: db as never, calls };
}
const ask = { recipient: "u1", kind: "compass.notice.event_match", category: "compass", key: "notice:n1", holder: "h1" };

describe("asking and settling", () => {
  it("off, or no such switch: nothing is asked", async () => {
    for (const state of [false, null]) {
      const { db, calls } = client(state);
      assert.deepEqual(await takeAllowance(db, ask), { go: true, hold: null });
      assert.deepEqual(calls, []);
    }
  });
  it("a push that is not discretionary never asks, whatever the switch says", async () => {
    const hold = { key: "k0", holder: "h0" };
    for (const kind of ["safe_return.missed", "telegraph.message", "trip_cancelled", "never.heard_of"]) {
      const { db, calls } = client("unreadable", [new Error("down")]);
      assert.deepEqual(await takeAllowance(db, { ...ask, kind, category: "trips" }), { go: true, hold: null });
      assert.deepEqual(await takeAllowance(db, { ...ask, kind, category: "trips", hold }), { go: true, hold }, "a unit taken under an older list still has to be settled");
      assert.equal(await allowanceMayApply(db, kind, "trips"), false);
      assert.deepEqual(calls, []);
    }
  });
  it("on: the database decides", async () => {
    const granted = client(true, [{ data: { outcome: "granted", hold: true } }]);
    assert.deepEqual(await takeAllowance(granted.db, ask), { go: true, hold: { key: "notice:n1", holder: "h1" } });
    assert.deepEqual(granted.calls, [["notification_allowance_reserve", { p_recipient: "u1", p_delivery_key: "notice:n1", p_kind: "compass.notice.event_match", p_holder: "h1" }]]);
    for (const reason of ["allowance_spent", "allowance_already_used", "allowance_misconfigured"]) assert.deepEqual(await takeAllowance(client(true, [{ data: { outcome: "refused", reason } }]).db, ask), { go: false, reason });
    assert.deepEqual(await takeAllowance(client(true, [{ data: { outcome: "baseline" } }]).db, ask), { go: true, hold: null });
  });
  it("on and unanswered, or answered with something else: nothing is sent, and the unit that may have been taken is named", async () => {
    for (const reply of [new Error("down"), { error: { code: "57014" } }, { error: { code: "PGRST202" } }, { data: null }, { data: { outcome: "yes" } }, { data: { outcome: "refused", reason: "other" } }] as Reply[]) {
      const { db, calls } = client(true, [reply]);
      assert.deepEqual(await takeAllowance(db, ask), { go: false, reason: ALLOWANCE_UNAVAILABLE, hold: { key: "notice:n1", holder: "h1" } });
      assert.equal(calls.length, 1, "the caller asks again under it, or gives it back");
    }
    const hold = { key: "k0", holder: "h0" };
    assert.deepEqual(await takeAllowance(client(true, [new Error("down")]).db, { ...ask, hold }), { go: false, reason: ALLOWANCE_UNAVAILABLE, hold });
  });
  it("neither can be read: a server that just read `off` goes on as before, every other one waits", async () => {
    const both = () => client("unreadable", [new Error("down")]).db, waits = { go: false, reason: ALLOWANCE_UNAVAILABLE, hold: { key: "notice:n1", holder: "h1" } };
    _forgetAllowanceSwitch();
    assert.deepEqual(await takeAllowance(both(), ask), waits, "nothing was read yet");
    await takeAllowance(client(false).db, ask);
    assert.deepEqual(await takeAllowance(both(), ask), { go: true, hold: null });
    await takeAllowance(client(true, [{ data: { outcome: "granted", hold: true } }]).db, ask);
    assert.deepEqual(await takeAllowance(both(), ask), waits, "it was on");
    await takeAllowance(client(false).db, ask);
    const clock = mock.method(Date, "now", () => performance.timeOrigin + performance.now() + OFF_REMEMBERED_MS + 1_000);
    try { assert.deepEqual(await takeAllowance(both(), ask), waits, "that was too long ago"); } finally { clock.mock.restore(); }
    _forgetAllowanceSwitch();
  });
  it("a unit whose reservation was never answered is given back, also when the reservation arrives late", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const late = client(true, [{ data: "missing" }, { data: "released" }]), hold = { key: "k", holder: "h" };
      const later = async () => { mock.timers.tick(LATE_RESERVATION_MS); for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
      await giveBackUnanswered(late.db, hold);
      assert.equal(late.calls.length, 1);
      await later();
      assert.deepEqual(late.calls.map(([name, args]) => [name, args.p_outcome]), Array(2).fill(["notification_allowance_settle", "not_delivered"]));
      const there = client(true, [{ data: "released" }]);
      await giveBackUnanswered(there.db, hold); await giveBackUnanswered(there.db, undefined);
      await later();
      assert.equal(there.calls.length, 1);
      // The push is in the retry queue after all, or nobody can say: the worker may be sending under this unit right now.
      for (const queued of [{ data: [{ id: "row" }] }, { error: { code: "57014" } }, { data: null }]) {
        const waiting = client(true, [{ data: "missing" }, { data: "released" }], {}, queued);
        await giveBackUnanswered(waiting.db, hold); await later();
        assert.equal(waiting.calls.length, 1, JSON.stringify(queued));
      }
    } finally { mock.timers.reset(); }
  });
  it("an unreadable switch on a database without 4508 changes nothing", async () => {
    assert.deepEqual(await takeAllowance(client("unreadable", [{ error: { code: "PGRST202" } }]).db, ask), { go: true, hold: null });
  });
  it("settling is tried twice and never throws; cleaning up neither", async () => {
    const { db, calls } = client(true, [new Error("down"), { error: { code: "08006" } }]);
    assert.equal(await settleAllowance(db, { key: "k", holder: "h" }, "accepted"), null);
    assert.equal(calls.length, 2);
    await settleAllowance(db, null, "accepted");
    assert.equal(calls.length, 2);
    // 4508 was rolled back while a push waited: its unit is gone, and nothing has to be tried again.
    const gone = client(true, [{ error: { code: "PGRST202" } }, { data: "accepted" }]);
    assert.equal(await settleAllowance(gone.db, { key: "k", holder: "h" }, "accepted"), null);
    assert.equal(gone.calls.length, 1);
    assert.equal(await pruneAllowance(client(true, [{ data: 5_000 }, { data: 3 }]).db), 5_003);
    assert.equal(await pruneAllowance(client(true, [new Error("down")]).db), 0);
    assert.equal(await pruneAllowance({} as never), 0);
  });
});

describe("the direct sender", () => {
  let asked: string[] = [];
  after(() => _setTestFetch(null));
  beforeEach(() => {
    asked = [];
    _setTestFetch((async (_u: unknown, init: { body: string }) => { const m = JSON.parse(init.body) as Array<{ to: string }>; asked.push(...m.map((x) => x.to)); return new Response(JSON.stringify({ data: m.map(() => ({ status: "ok", id: "t" })) })); }) as never);
  });
  const nudge: PushPayload = { title: "t", body: "b", data: { type: "stamp_milestone" } };
  const to = ["u1", "u2"].map((userId) => ({ userId, tokens: [`ExponentPushToken[${userId}]`] }));
  it("off: everybody, and no call", async () => {
    const { db, calls } = client(false);
    assert.equal((await sendPushWithRetry(db, to, nudge)).sent, 2);
    assert.deepEqual([asked.length, calls.length], [2, 0]);
  });
  it("on: only who has a unit, and the unit is settled with the provider's answer", async () => {
    const { db, calls } = client(true, [{ data: { outcome: "granted", hold: true } }, { data: { outcome: "refused", reason: "allowance_spent" } }]);
    assert.equal((await sendPushWithRetry(db, to, nudge)).sent, 1);
    assert.deepEqual(asked, ["ExponentPushToken[u1]"]);
    assert.deepEqual([calls.length, calls[2]![0], calls[2]![1].p_outcome], [3, "notification_allowance_settle", "accepted"]);
  });
  it("a request the provider refuses for good costs its people nothing, also in a large send", async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ userId: `u${i}`, tokens: [`ExponentPushToken[u${i}]`] }));
    let request = 0;
    _setTestFetch((async (_u: unknown, init: { body: string }) => (request += 1) === 1 ? new Response(JSON.stringify({ data: (JSON.parse(init.body) as unknown[]).map(() => ({ status: "ok", id: "t" })) })) : new Response("no", { status: 400 })) as never);
    const { db, calls } = client(true, Array.from({ length: 101 }, () => ({ data: { outcome: "granted", hold: true } })));
    assert.equal((await sendPushWithRetry(db, many, nudge)).sent, 100);
    const settled = calls.filter(([name]) => name === "notification_allowance_settle").map(([, args]) => args.p_outcome);
    assert.deepEqual([settled.filter((o) => o === "accepted").length, settled.filter((o) => o === "not_delivered").length], [100, 1]);
  });
  it("on, everything spent: an essential push goes out to everybody", async () => {
    const { db, calls } = client(true, [new Error("down")]);
    assert.equal((await sendPushWithRetry(db, to, { title: "t", body: "b", data: { type: "trip_cancelled" } })).sent, 2);
    assert.deepEqual(calls, []);
  });
});
