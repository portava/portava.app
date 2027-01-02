/**
 * The server's timed layover return reminders (owner decision of 27 December
 * 2026, roadmap line 342): two reminders, once each, only while the return time
 * is certified, only to phones whose app knows them, and none made up for later.
 *
 * The real sender, notification service, router and push code run on the
 * table-backed fake; the push provider is a stand-in. The fake has no unique
 * index, so two servers at once are proven on PostgreSQL in
 * db/layoverReturnReminders.db.test.ts.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/layoverReturnReminders.test.ts
 */
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { airportRow, makeLayoverDb, sessionRow } from "./helpers/fakeLayoverDb.js";
import { _setTestFetch } from "../lib/push.js";
import { recordPushDeviceCapabilities, returnReminderAddresses } from "../lib/pushDeviceCapability.js";
import { _resetLayoverReturnReminders, runLayoverReturnReminderTick } from "../lib/layoverReturnReminderScheduler.js";
import { STARTED_SCHEDULERS } from "../lib/schedulerCoverage.js";
import { certifySessionFeasibility } from "../services/airport/LayoverFeasibility.js";
import { getSession } from "../services/airport/LayoverSessionService.js";
import { resolveSessionAirport } from "../services/airport/LayoverSnapshot.js";
import { notifyLayoverOpportunity } from "../services/airport/LayoverOpportunityNotifier.js";
import { returnAlertPolicy, returnReminderReplaceId } from "../services/airport/LayoverReturnEscalation.js";
import {
  dueReturnReminder, returnReminderWords, sendDueReturnReminder, sendDueReturnReminders, serverSendsReturnReminders,
} from "../services/airport/LayoverReturnReminders.js";

const MIN = 60_000;
const START = Date.UTC(2026, 8, 8, 4, 0, 0); // 12:00 in Taipei: no night band, no quiet hours in question
const USER = "aa000000-0000-4000-8000-0000000000aa";
const LAYOVER = "bb000000-0000-4000-8000-0000000000bb";
const FLAG = "layover_server_return_reminders_enabled";
const NEW_PHONE = "ExponentPushToken[new]", OLD_PHONE = "ExponentPushToken[old]";
const phone = (push_token: string, capable: boolean | null) => ({ id: push_token, user_id: USER, push_token, layover_return_reminders_capable: capable });

let pushed: Array<{ to: string; title: string; body: string; collapseId?: string; tag?: string }> = [];
let provider: () => Response;
beforeEach(() => {
  pushed = [];
  provider = () => new Response(JSON.stringify({ data: pushed.map(() => ({ status: "ok", id: "ticket" })) }), { status: 200 });
  _setTestFetch((async (_url: unknown, init: RequestInit) => { pushed.push(...JSON.parse(String(init.body))); return provider(); }) as typeof fetch);
  mock.timers.enable({ apis: ["Date"], now: START });
  _resetLayoverReturnReminders();
});
afterEach(() => { mock.timers.reset(); _setTestFetch(null); });

type Tables = Record<string, any[]>;
interface World { tables: Tables; db: any; failures: Record<string, { message: string; code?: string }>; deadline: number }

/** The return time as the layover's page certifies it. */
async function deadlineOf(db: any): Promise<number> {
  const owned = await getSession(db, LAYOVER, USER); assert.ok(owned.ok && owned.session);
  const found = await resolveSessionAirport(db, owned.session); assert.ok(found.ok);
  return certifySessionFeasibility(found.airport, owned.session, { nowMs: Date.now() }).deadline.hardReturnTime.getTime();
}

async function world(over: { phones?: any[]; session?: Record<string, unknown>; profileToken?: string | null } = {}): Promise<World> {
  const tables: Tables = {
    feature_flags: [{ flag: FLAG, enabled: true }, { flag: "airport_mode_enabled", enabled: true }, { flag: "push_notifications_enabled", enabled: true }],
    airport_profiles: [airportRow()],
    layover_sessions: [sessionRow({ id: LAYOVER, user_id: USER, ...over.session }, { nowMs: START })],
    notifications: [], notification_delivery_attempts: [],
    notification_devices: over.phones ?? [phone(NEW_PHONE, true)],
    profiles: [{ id: USER, expo_push_token: over.profileToken ?? null }],
  };
  const failures: World["failures"] = {};
  const db = makeLayoverDb(tables, { failures });
  return { tables, db, failures, deadline: await deadlineOf(db) };
}
const at = (ms: number) => mock.timers.setTime(ms);
const send = (w: World, since = START) => sendDueReturnReminder(w.db, { id: LAYOVER, userId: USER }, since);
const timed = (w: World) => w.tables.notifications!.filter((n) => n.source_type === "layover_return_timed");
const to = () => pushed.map((p) => p.to).sort();
function flight(w: World, minutes: number) {
  const s = w.tables.layover_sessions![0]!;
  s.departure_time = new Date(Date.parse(s.departure_time) + minutes * MIN).toISOString();
}

/** What a changed flight publishes when the return state goes from `before` to `after`. */
const change = (before: string, after: string, priority = "high") => ({
  event: { eventId: "e1", eventType: "flight.departure_delayed", dedupKey: "dk-1" },
  diff: { returnStateBefore: before, returnStateAfter: after, returnStateChanged: true },
  opportunity: { why: ["x"], reasonCodes: [] },
  notify: { notify: true, priority, reason: "the return state changed", returnAction: {
    from: before === "NORMAL" ? "explore" : "start_heading_back", to: after === "RETURN_NOW" ? "leave_now" : "start_heading_back",
    fromLevel: 0, toLevel: after === "RETURN_NOW" ? 2 : 1, escalated: true, actionable: true, essential: after === "RETURN_NOW",
  } },
}) as any;

describe("when a reminder is due", () => {
  const D = START + 10 * 60 * MIN;
  it("two instants, each from two minutes before to ten minutes after, and nothing later", () => {
    const due = (min: number) => dueReturnReminder(D, D + min * MIN, START)?.rung ?? null;
    assert.deepEqual([-33, -32, -30, -21, -20, -3, -2, 0, 9, 10, 20, 40, 120].map(due),
      [null, "RETURN_SOON", "RETURN_SOON", "RETURN_SOON", null, null, "RETURN_NOW", "RETURN_NOW", "RETURN_NOW", null, null, null, null]);
  });
  it("an instant that had passed when this server began to send is not made up for", () => {
    assert.equal(dueReturnReminder(D, D + MIN, D), null);
    assert.equal(dueReturnReminder(D, D + MIN, D - 1)?.rung, "RETURN_NOW");
    assert.equal(dueReturnReminder(D, D - 25 * MIN, D - 26 * MIN), null);
  });
});

describe("the two reminders", () => {
  it("head back soon, 30 minutes before; head back now, at the return time; each once, in the phone's own words", async () => {
    const w = await world();
    const hour = new Date(w.deadline + 8 * 60 * MIN).toISOString().slice(11, 16);
    at(w.deadline - 33 * MIN); assert.equal(await send(w), "not_due");
    at(w.deadline - 30 * MIN); assert.equal(await send(w), "sent");
    assert.equal(await send(w), "already_said");
    at(w.deadline - 21 * MIN); assert.equal(await send(w), "already_said");
    at(w.deadline); assert.equal(await send(w), "sent");
    at(w.deadline + 9 * MIN); assert.equal(await send(w), "already_said");
    for (const later of [20, 40]) { at(w.deadline + later * MIN); assert.equal(await send(w), "not_due", "there is no third reminder"); }
    assert.deepEqual(timed(w).map((n) => [n.event_type, n.priority, n.source_id]), [
      ["layover.return.start_heading_back", "important", `${LAYOVER}:start_heading_back`],
      ["layover.return.leave_now", "urgent", `${LAYOVER}:leave_now`],
    ]);
    assert.deepEqual(pushed.map((p) => [p.title, p.body, p.collapseId, p.tag]), (["RETURN_SOON", "RETURN_NOW"] as const).map((rung) => {
      const words = returnReminderWords(rung, "TPE", hour), name = returnReminderReplaceId(LAYOVER, rung);
      return [words.title, words.body, name, name];
    }));
  });

  it("the first pass of a server two hours after the return time sends nothing", async () => {
    const w = await world(); at(w.deadline + 2 * 60 * MIN);
    assert.deepEqual(await sendDueReturnReminders(w.db, Date.now()), { examined: Date.now() < Date.parse(w.tables.layover_sessions![0]!.departure_time) ? 1 : 0, sent: 0, failed: 0 });
    assert.deepEqual([pushed, w.tables.notifications], [[], []]);
  });

  it("a server that was down over the first one sends only the one that is due now", async () => {
    const w = await world(); at(w.deadline);
    assert.equal(await send(w), "sent");
    assert.deepEqual(timed(w).map((n) => n.event_type), ["layover.return.leave_now"]);
  });

  it("a layover that is over gets nothing, also one still marked active whose flight has left", async () => {
    for (const status of ["completed", "cancelled", "expired"]) {
      const w = await world({ session: { status } }); at(w.deadline);
      assert.equal(await send(w), "over", status);
      assert.equal((await sendDueReturnReminders(w.db, START)).examined, 0);
    }
    const gone = await world(); at(gone.deadline);
    gone.tables.layover_sessions![0]!.departure_time = new Date(gone.deadline - MIN).toISOString();
    assert.equal(await send(gone), "over");
    assert.equal((await sendDueReturnReminders(gone.db, START)).examined, 0);
    assert.deepEqual(pushed, []);
  });

  it("a flight changed on the trip page moves the reminder, and one already sent is sent again only for a return time at least five minutes later", async () => {
    const w = await world();
    at(w.deadline - 30 * MIN); assert.equal(await send(w), "sent");
    flight(w, 4); const near = await deadlineOf(w.db);
    at(near - 30 * MIN); assert.equal(await send(w), "already_said");
    flight(w, 56); const later = await deadlineOf(w.db);
    assert.ok(later - w.deadline >= 55 * MIN);
    at(w.deadline); assert.equal(await send(w), "not_due", "the old instant no longer counts");
    at(later - 30 * MIN); assert.equal(await send(w), "sent");
    assert.equal(await send(w), "already_said");
    assert.equal(timed(w).length, 2);
    assert.notEqual(timed(w)[0].id, timed(w)[1].id);
    flight(w, -20); const earlier = await deadlineOf(w.db);
    at(earlier - 2 * MIN); assert.equal(await send(w), "sent");
    assert.equal(timed(w).at(-1).event_type, "layover.return.leave_now");
  });

  it("a warning after a change that has just said the same is not repeated", async () => {
    const w = await world(); at(w.deadline - 31 * MIN);
    w.tables.notifications!.push({ id: "r", user_id: USER, source_type: "layover_return", source_id: `${LAYOVER}:start_heading_back`, created_at: new Date().toISOString(), metadata: {} });
    at(w.deadline - 30 * MIN); assert.equal(await send(w), "already_said");
    at(w.deadline); assert.equal(await send(w), "sent", "it said nothing about leaving now");
  });

  it("a return time or a history that cannot be read sends nothing and counts as failed", async () => {
    for (const read of ["airport_profiles:select", "notifications:select", "notification_devices:select"]) {
      const w = await world(); at(w.deadline); w.failures[read] = { message: "connection reset" };
      assert.equal(await send(w), "failed", read);
      assert.equal((await sendDueReturnReminders(w.db, START)).failed, 1);
      assert.deepEqual([pushed, w.tables.notifications], [[], []], read);
    }
    const w = await world(); w.failures["layover_sessions:select"] = { message: "connection reset" };
    await assert.rejects(sendDueReturnReminders(w.db, START), /could not be read/);
  });
});

describe("read again just before the push", () => {
  const cases: Array<[string, (w: World) => void]> = [
    ["the layover ended", (w) => { w.tables.layover_sessions![0]!.status = "completed"; }],
    ["the flight was moved", (w) => flight(w, 90)],
    ["the switch was turned off", (w) => { w.tables.feature_flags![0]!.enabled = false; }],
    ["the layover cannot be read", (w) => { w.failures["layover_sessions:select"] = { message: "connection reset" }; }],
  ];
  for (const [name, happens] of cases) it(`${name} after the notice was written: no push, and the notice is taken back`, async () => {
    const w = await world(); at(w.deadline);
    const rows = w.tables.notifications!;
    rows.push = (...added: any[]) => { const n = Array.prototype.push.apply(rows, added); happens(w); return n; };
    assert.equal(await send(w), "withdrawn");
    assert.deepEqual([pushed, rows.length], [[], 0]);
  });
});

describe("a traveler who reported being back at the airport", () => {
  const report = (w: World, checkpoint_type: string, at: number) => {
    (w.tables.layover_checkpoints ??= []).push({ id: `c${w.tables.layover_checkpoints?.length ?? 0}`, session_id: LAYOVER, checkpoint_type,
      observed_at: new Date(at).toISOString(), source: "TRAVELLER", confidence: "MEDIUM", expires_at: new Date(at + 24 * 60 * MIN).toISOString() });
  };
  const reporting = async () => { const w = await world(); w.tables.feature_flags!.push({ flag: "layover_decision_persistence_enabled", enabled: true }); return w; };

  it("is not told to head back, soon or now", async () => {
    const w = await reporting();
    report(w, "LANDSIDE_EXIT", START); report(w, "AIRPORT_REENTRY", w.deadline - 40 * MIN);
    at(w.deadline - 30 * MIN); assert.equal(await send(w), "over");
    at(w.deadline); assert.equal(await send(w), "over");
    assert.deepEqual([pushed, w.tables.notifications], [[], []]);
  });
  it("is told again after leaving the airport once more", async () => {
    const w = await reporting();
    report(w, "AIRPORT_REENTRY", w.deadline - 60 * MIN); report(w, "LANDSIDE_EXIT", w.deadline - 50 * MIN);
    at(w.deadline); assert.equal(await send(w), "sent");
  });
  it("and one whose reports cannot be read is told", async () => {
    const w = await reporting(); w.failures["layover_checkpoints:select"] = { message: "connection reset" };
    at(w.deadline); assert.equal(await send(w), "sent");
  });
  it("gets no push when the report comes after the notice was written", async () => {
    const w = await reporting(); at(w.deadline);
    const rows = w.tables.notifications!;
    rows.push = (...added: any[]) => { const n = Array.prototype.push.apply(rows, added); report(w, "AIRPORT_REENTRY", w.deadline); return n; };
    assert.equal(await send(w), "withdrawn");
    assert.deepEqual([pushed, rows.length], [[], 0]);
  });

  /** The warning at once after a changed flight, which is not one of the timed ones. */
  const changed = (w: World, before: string, after: string, extra: Record<string, unknown> = {}) =>
    notifyLayoverOpportunity(w.db, USER, LAYOVER, { ...change(before, after), ...extra });
  const warnings = (w: World) => w.tables.notifications!.filter((n) => n.source_type === "layover_return").map((n) => [n.event_type, n.body]);

  it("is not told to head back by a changed flight either; the change itself is still told", async () => {
    for (const [before, after] of [["NORMAL", "RETURN_SOON"], ["RETURN_SOON", "RETURN_NOW"]] as const) {
      const w = await reporting(); report(w, "AIRPORT_REENTRY", START);
      const said = await changed(w, before, after);
      assert.deepEqual(warnings(w), []);
      assert.equal(said.emitted && said.returnWarning, undefined);
      assert.deepEqual(w.tables.notifications!.map((n) => n.event_type), ["compass.layover.opportunity"]);
    }
  });
  it("nor by a change that leaves the return state as it was", async () => {
    const w = await reporting(); report(w, "AIRPORT_REENTRY", START);
    assert.deepEqual(await changed(w, "RETURN_NOW", "RETURN_NOW", { notify: { notify: false, reason: "no material change" } }), { emitted: false, reason: "not_notify_worthy" });
    assert.deepEqual(w.tables.notifications, []);
  });
  it("is told that the connection is at risk, but not to get to the airport", async () => {
    const atRisk = { notify: { notify: true, priority: "high", reason: "x", returnAction: { from: "leave_now", to: "get_help", fromLevel: 2, toLevel: 3, escalated: true, actionable: true, essential: true } } };
    const back = await reporting(); report(back, "AIRPORT_REENTRY", START);
    await changed(back, "RETURN_NOW", "CONNECTION_AT_RISK", atRisk);
    assert.deepEqual(warnings(back), [["layover.return.get_help", "Your connection is at risk — find help at the airport."]]);
    const out = await reporting();
    await changed(out, "RETURN_NOW", "CONNECTION_AT_RISK", atRisk);
    assert.deepEqual(warnings(out), [["layover.return.get_help", "Your connection is at risk — get to the airport and find help."]]);
  });
  it("a changed flight still warns after leaving once more, and when the reports cannot be read", async () => {
    const again = await reporting(); report(again, "AIRPORT_REENTRY", START - 2 * MIN); report(again, "LANDSIDE_EXIT", START - MIN);
    await changed(again, "RETURN_SOON", "RETURN_NOW");
    const unread = await reporting(); report(unread, "AIRPORT_REENTRY", START); unread.failures["layover_checkpoints:select"] = { message: "connection reset" };
    await changed(unread, "RETURN_SOON", "RETURN_NOW");
    for (const w of [again, unread]) assert.deepEqual(warnings(w).map(([event]) => event), ["layover.return.leave_now"]);
  });
});

describe("which phones", () => {
  it("only the ones whose app reported that it knows these reminders; an address without a phone row counts as an older app", async () => {
    const w = await world({ phones: [phone(NEW_PHONE, true), phone(OLD_PHONE, null), phone("ExponentPushToken[no]", false)], profileToken: "ExponentPushToken[legacy]" });
    at(w.deadline); assert.equal(await send(w), "sent");
    assert.deepEqual(to(), [NEW_PHONE]);
  });
  it("a person with only older phones is warned by the phone alone, without a second notice", async () => {
    const w = await world({ phones: [phone(OLD_PHONE, null)] }); at(w.deadline);
    assert.equal(await send(w), "phone_only");
    assert.deepEqual([pushed, w.tables.notifications], [[], []]);
  });
  it("which phones know them cannot be read: no timed push, while a warning after a change goes to all", async () => {
    const w = await world(); w.failures["notification_devices:select"] = { message: "column does not exist", code: "42703" };
    assert.deepEqual(await returnReminderAddresses(w.db, USER, "timed", [NEW_PHONE, OLD_PHONE]), []);
    assert.deepEqual(await returnReminderAddresses(w.db, USER, "others", [NEW_PHONE, OLD_PHONE]), [NEW_PHONE, OLD_PHONE]);
  });
  it("pushes switched off in Rumazi: the notice stands in the Activity Center and the push is suppressed", async () => {
    const w = await world();
    w.tables.notification_preferences = [{ user_id: USER, push_enabled: false, in_app_enabled: true }];
    at(w.deadline - 30 * MIN); await send(w);
    assert.equal(timed(w).length, 1);
    assert.deepEqual(pushed, []);
    assert.equal(w.tables.notification_delivery_attempts!.find((a) => a.channel === "push")?.status, "suppressed");
  });
  it("a push that is tried again keeps the same addresses and the same name", async () => {
    const w = await world({ phones: [phone(NEW_PHONE, true), phone(OLD_PHONE, null)] }); at(w.deadline);
    provider = () => new Response("busy", { status: 503 });
    await send(w);
    const queued = (w.tables.push_retry_queue ?? [])[0];
    assert.ok(queued, JSON.stringify(w.tables.notification_delivery_attempts));
    const kept = JSON.stringify(queued);
    assert.ok(kept.includes(NEW_PHONE) && !kept.includes(OLD_PHONE), kept);
    assert.ok(kept.includes(returnReminderReplaceId(LAYOVER, "RETURN_NOW")), kept);
  });
});

describe("a warning after a changed flight, once the timed one has gone out", () => {
  const plain = (w: World) => w.tables.notifications!.filter((n) => n.source_type === "layover_return");
  /** The warning starts its push and does not wait for it: this waits until the attempt is on record. */
  const warn = async (w: World) => {
    await notifyLayoverOpportunity(w.db, USER, LAYOVER, change("RETURN_SOON", "RETURN_NOW"));
    const done = () => plain(w).every((n) => w.tables.notification_delivery_attempts!.some((a) => a.notification_id === n.id && a.channel === "push" && a.status !== "pending"));
    for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setImmediate(r));
    assert.ok(done(), "the push of the warning was decided");
  };

  it("reaches only the phones that the timed one left out", async () => {
    const w = await world({ phones: [phone(NEW_PHONE, true), phone(OLD_PHONE, null)] });
    at(w.deadline); assert.equal(await send(w), "sent"); pushed = [];
    at(w.deadline + MIN); await warn(w);
    assert.equal(plain(w).length, 1);
    assert.deepEqual(to(), [OLD_PHONE]);
  });
  it("is not repeated when every phone has had the timed one", async () => {
    const w = await world(); at(w.deadline); assert.equal(await send(w), "sent"); pushed = [];
    at(w.deadline + MIN); await warn(w);
    assert.deepEqual([plain(w), pushed], [[], []]);
  });
  it("goes to every phone when the timed push failed, or when nobody can tell", async () => {
    for (const make of [
      (w: World) => { w.tables.notification_delivery_attempts!.length = 0; },
      (w: World) => { w.failures["notification_delivery_attempts:select"] = { message: "connection reset" }; },
    ]) {
      const w = await world({ phones: [phone(NEW_PHONE, true), phone(OLD_PHONE, null)] });
      at(w.deadline); await send(w); pushed = []; make(w);
      at(w.deadline + MIN); await warn(w);
      assert.deepEqual(to(), [NEW_PHONE, OLD_PHONE]);
    }
  });
  it("goes to every phone again when the person was told something else in between", async () => {
    const w = await world(); at(w.deadline); await send(w); pushed = [];
    at(w.deadline + MIN);
    w.tables.notifications!.push({ id: "eased", user_id: USER, source_type: "layover_replan", source_id: "x", action_url: `/airport/sessions/${LAYOVER}`, created_at: new Date().toISOString() });
    at(w.deadline + 2 * MIN); await warn(w);
    assert.deepEqual(to(), [NEW_PHONE]);
  });
  it("goes to every phone when the timed one was for a return time that a flight change without a notice has replaced", async () => {
    const w = await world(); at(w.deadline); assert.equal(await send(w), "sent"); pushed = [];
    flight(w, 120); // by the flight's own sync: it writes no notice
    at(w.deadline + 30 * MIN); flight(w, -105);
    assert.equal(await deadlineOf(w.db), w.deadline + 15 * MIN);
    await warn(w);
    assert.equal(plain(w).length, 1);
    assert.deepEqual(to(), [NEW_PHONE]);
  });
  it("goes to every phone when the present return time cannot be read, and is not repeated for one that moved by less than five minutes", async () => {
    const unread = await world(); at(unread.deadline); await send(unread); pushed = [];
    unread.failures["airport_profiles:select"] = { message: "connection reset" };
    at(unread.deadline + MIN); await warn(unread);
    assert.deepEqual(to(), [NEW_PHONE]);
    const near = await world(); at(near.deadline); await send(near); pushed = [];
    flight(near, 4); at(near.deadline + MIN); await warn(near);
    assert.deepEqual([plain(near), pushed], [[], []]);
  });
  it("without any timed one it goes to every phone, as before", async () => {
    const w = await world({ phones: [phone(NEW_PHONE, true), phone(OLD_PHONE, null)] });
    at(w.deadline); await warn(w);
    assert.deepEqual(to(), [NEW_PHONE, OLD_PHONE]);
  });
});

describe("what a phone reports when it registers", () => {
  const register = async (w: World, capabilities: unknown) => { const r = await recordPushDeviceCapabilities(w.db, USER, NEW_PHONE, capabilities); return [r, w.tables.notification_devices![0].layover_return_reminders_capable]; };
  it("true and false are kept; a registration without the report, by an older app, clears it", async () => {
    const w = await world();
    assert.deepEqual(await register(w, { layoverReturnReminders: false }), ["recorded", false]);
    assert.deepEqual(await register(w, { iosTimeSensitive: true, layoverReturnReminders: true }), ["recorded", true]);
    assert.deepEqual(await register(w, { iosTimeSensitive: true }), ["recorded", null]);
    await register(w, { layoverReturnReminders: true });
    assert.deepEqual(await register(w, undefined), ["recorded", null]);
  });
  it("before 4462 the column is missing: the other capability is still recorded", async () => {
    const w = await world(); const from = w.db.from;
    w.db.from = (t: string) => { const b = from(t); if (t !== "notification_devices") return b; const update = b.update;
      b.update = (patch: any) => { if ("layover_return_reminders_capable" in patch) { const gone: any = { eq: () => gone, then: (ok: any) => Promise.resolve({ data: null, error: { code: "42703", message: "column notification_devices.layover_return_reminders_capable does not exist" } }).then(ok) }; return gone; } return update(patch); };
      return b; };
    assert.equal(await recordPushDeviceCapabilities(w.db, USER, NEW_PHONE, { iosTimeSensitive: true, layoverReturnReminders: true }), "recorded");
    assert.equal(w.tables.notification_devices![0].ios_time_sensitive_capable, true);
  });
});

describe("the minute pass and its switch", () => {
  it("off, absent or unreadable: nothing is sent, and the overview does not say that the server sends", async () => {
    for (const make of [
      (w: World) => { w.tables.feature_flags![0]!.enabled = false; },
      (w: World) => { w.tables.feature_flags!.shift(); },
      (w: World) => { w.tables.feature_flags![1]!.enabled = false; },
      (w: World) => { w.failures["feature_flags:select"] = { message: "connection reset" }; },
    ]) {
      const w = await world(); at(w.deadline); make(w);
      const status = await runLayoverReturnReminderTick({ client: w.db });
      assert.equal(status.off, true);
      assert.equal(await serverSendsReturnReminders(w.db), false);
      assert.deepEqual([pushed, w.tables.notifications], [[], []]);
    }
    assert.equal("serverSends" in returnAlertPolicy(), false);
    assert.equal(returnAlertPolicy(true).serverSends, true);
  });
  it("on: it sends from its first pass on, and again only from a new first pass after the switch was off", async () => {
    const w = await world(), tick = () => runLayoverReturnReminderTick({ client: w.db });
    at(w.deadline - 40 * MIN); assert.deepEqual((await tick()).last, { examined: 1, sent: 0, failed: 0 });
    at(w.deadline - 31 * MIN); assert.equal((await tick()).last?.sent, 1);
    w.tables.feature_flags![0]!.enabled = false;
    at(w.deadline - MIN); await tick();
    w.tables.feature_flags![0]!.enabled = true;
    at(w.deadline + MIN); assert.equal((await tick()).last?.sent, 0, "its instant had passed when sending began again");
    assert.equal(pushed.length, 1);
  });
  it("a pass that could not decide about a layover is reported as failing, and the next good one clears it", async () => {
    const w = await world(); at(w.deadline); w.failures["airport_profiles:select"] = { message: "connection reset" };
    assert.equal((await runLayoverReturnReminderTick({ client: w.db })).consecutiveFailures, 1);
    delete w.failures["airport_profiles:select"];
    const good = await runLayoverReturnReminderTick({ client: w.db });
    assert.deepEqual([good.consecutiveFailures, good.lastSuccessAt], [0, new Date(w.deadline).toISOString()]);
    assert.equal((await runLayoverReturnReminderTick({ client: null })).consecutiveFailures, 1);
  });
  it("is started with the server and reported in the health check", () => {
    assert.deepEqual(STARTED_SCHEDULERS.find((s) => s.start === "startLayoverReturnReminderScheduler")?.reportedAs, ["layoverReturnReminders"]);
  });
});
