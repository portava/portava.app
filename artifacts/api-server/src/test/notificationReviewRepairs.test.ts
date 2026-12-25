/**
 * Repairs 2 to 8 after the review of 2026-12-19 (notification decisions, lifetimes and
 * worker-only mode). Each case names the fault the review reproduced. The cases that need the
 * real database, two or three worker processes and a kill are in
 * db/notificationCutover.db.test.ts: K2 (claim first, second worker interrupted), T1 (expiry sent
 * to the provider), Q1 (bounded claim, safety first), RC1 (delayed receipts), L1 (attempts left pending).
 *
 * Nothing here reaches a provider: every request goes to a function of this file.
 */
process.env.TZ = "America/New_York"; // the server's own zone must not show in any text below

import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { makeFailClosedClient } from "./helpers/failClosedSupabase.js";
import { _setTestFetch, pushTtl, sendPushNotification } from "../lib/push.js";
import { noticeEventTime, ORIGINAL_EVENT_AT } from "../lib/noticeEventTime.js";
import { PushRetryQueue, noticeEventAt, noticePushExpired, noticePushTtlSeconds, pushTtlSeconds, PUSH_USEFUL_FOR_MS } from "../lib/pushRetryQueue.js";
import { expectedBackTime, travellerTimeZone, NO_TIMER_TIME } from "../services/safeReturn/expectedBackTime.js";
import { evaluateNotification, redactLocationText } from "../compass/CompassNotificationEngine.js";
import { gateRefusesNow, GATE_REFUSES_NOW, RetryCheckUnreadable, alertNoLongerTrue, BUDDY_ALERT_NOT_OPEN } from "../lib/pushRetrySafety.js";
import { sendPushWithRetry } from "../lib/pushWithRetry.js";
import { reportOwedReceiptAlarms, RECEIPT_ATTEMPTS_PER_PASS, readDueReceipts, _setTestReceiptsFetch, RECEIPTS_ALL_FAILED, RECEIPT_WAIT_MS, RECEIPT_GIVE_UP_MS } from "../lib/pushReceipts.js";
import { _resetPushProviderAlarm, setPushProviderPager } from "../lib/pushProviderAlarm.js";
import { notificationBacklog, startNotificationWorkerOnly, WORKER_ONLY_RETRY_PASSES_EXPECTED, type WorkerBacklog } from "../lib/notificationWorkerOnly.js";
import { workerDrainSetting } from "../scripts/runNotificationWorker.js";
import { warnWhenClocksDiffer, _resetClockWarning, CLOCK_DIFFERENCE_WARN_MS } from "../services/notifications/NotificationService.js";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const TOKEN = "ExponentPushToken[one]";
const TOKEN_2 = "ExponentPushToken[two]";
const FLAG_ON = { flag: "push_notifications_enabled", enabled: true };
const ok = (n: number) => new Response(JSON.stringify({ data: Array.from({ length: n }, (_, i) => ({ status: "ok", id: `t-${i}` })) }), { status: 200 });

/** Captures what would go to the provider and answers one ok ticket for each message. */
function provider(): Array<Array<Record<string, unknown>>> {
  const requests: Array<Array<Record<string, unknown>>> = [];
  _setTestFetch((async (_url: unknown, init?: RequestInit) => {
    const messages = JSON.parse(String(init?.body ?? "[]")) as Array<Record<string, unknown>>;
    requests.push(messages);
    return ok(messages.length);
  }) as typeof fetch);
  return requests;
}
afterEach(() => { _setTestFetch(null); _setTestReceiptsFetch(null); _resetPushProviderAlarm(); _resetClockWarning(); });

describe("repair 2: the provider is told how long the push stays useful (ttl)", () => {
  it("the push client forwards ttl as whole seconds, and sends none when the caller names none", async () => {
    const requests = provider();
    await sendPushNotification([TOKEN], { title: "t", body: "b", ttl: 44.9 });
    await sendPushNotification([TOKEN], { title: "t", body: "b" });
    await sendPushNotification([TOKEN], { title: "t", body: "b", ttl: -3 });
    assert.deepEqual(requests.map((r) => ["ttl" in r[0]!, r[0]!.ttl]), [[true, 44], [false, undefined], [true, 0]]);
    assert.deepEqual([pushTtl({ title: "", body: "", ttl: Number.NaN }), pushTtl(undefined)], [undefined, undefined]);
  });

  it("what is left of each lifetime: a call 45 s, Need Help 15 min, an SOS 30 min, counted from the event and never extended", () => {
    const at = Date.parse("2026-12-20T10:00:00.000Z");
    const notice = (eventType: string, category: string, ageMs: number) => ({ eventType, category, createdAt: new Date(at - ageMs).toISOString() });
    assert.equal(noticePushTtlSeconds(notice("call.incoming", "message", 0), at), 45);
    assert.equal(noticePushTtlSeconds(notice("call.incoming", "message", 40_000), at), 5);
    assert.equal(noticePushTtlSeconds(notice("circle.need_help_host_alert", "circle", 60_000), at), 14 * 60);
    assert.equal(noticePushTtlSeconds(notice("telegraph.sos", "safety", 29 * 60_000 + 500), at), 59);
    assert.equal(noticePushTtlSeconds(notice("telegraph.sos", "safety", 31 * 60_000), at), 0, "never negative");
    assert.equal(noticePushTtlSeconds(notice("booking.confirmed", "booking", 0), at), 15 * 60);
    // A notice dated in the future (a clock ahead on the database) does not get more than its lifetime.
    assert.equal(noticePushTtlSeconds(notice("call.incoming", "message", -60_000), at), 45);
    // A retry counts from the same start: ten minutes into an SOS, twenty are left, not thirty.
    const sos = { title: "", body: "", retryClass: "safety" } as never;
    assert.equal(pushTtlSeconds(sos, new Date(at - 10 * 60_000).toISOString(), at), 20 * 60);
    assert.equal(pushTtlSeconds({ title: "", body: "" }, undefined, at, false), PUSH_USEFUL_FOR_MS.unbacked! / 1_000, "no readable start: the whole lifetime");
  });
});

describe("repair 8: the lifetime of a notice written late counts from its message", () => {
  const message = "2026-12-20T10:00:00.000Z";
  const late = (minutes: number) => new Date(Date.parse(message) + minutes * 60_000).toISOString();

  it("a help request told 14 minutes late is useful until 30 minutes after the MESSAGE, not 44", () => {
    const notice = { eventType: "telegraph.safety_alert", category: "safety", createdAt: late(14), metadata: { [ORIGINAL_EVENT_AT]: message } };
    assert.equal(noticeEventAt(notice), message);
    assert.equal(noticePushExpired(notice, Date.parse(late(29))), false);
    assert.equal(noticePushExpired(notice, Date.parse(late(31))), true, "it used to be sent up to 43.5 minutes after the request");
    assert.equal(noticePushTtlSeconds(notice, Date.parse(late(14))), 16 * 60);
    // The same notice without the stored time keeps the old start.
    assert.equal(noticePushExpired({ ...notice, metadata: {} }, Date.parse(late(31))), false);
  });

  it("an ALL CLEAR told late ends 15 minutes after its message", () => {
    const notice = { eventType: "telegraph.safety_all_clear", category: "safe_return", createdAt: late(10), metadata: { [ORIGINAL_EVENT_AT]: message } };
    assert.equal(noticePushExpired(notice, Date.parse(late(14))), false);
    assert.equal(noticePushExpired(notice, Date.parse(late(16))), true);
  });

  it("a stored time that is later than the notice, or unreadable, never lengthens the life", () => {
    assert.equal(noticeEventTime(late(0), { [ORIGINAL_EVENT_AT]: late(20) }), late(0));
    assert.equal(noticeEventTime(late(0), { [ORIGINAL_EVENT_AT]: "soon" }), late(0));
    assert.equal(noticeEventTime(late(0), { [ORIGINAL_EVENT_AT]: 5 }), late(0));
    assert.equal(noticeEventTime(late(0), null), late(0));
  });
});

describe("repair 3: 'expected back by' is in the traveller's time zone and names it", () => {
  const timerEnd = "2026-12-20T15:30:00.000Z";

  it("Da Nang reads 10:30 PM GMT+7 whatever zone the server runs in; with no zone it says UTC", () => {
    assert.equal(expectedBackTime(timerEnd, "Asia/Ho_Chi_Minh"), "10:30 PM GMT+7");
    assert.equal(expectedBackTime(timerEnd, null), "03:30 PM UTC");
    assert.equal(expectedBackTime(timerEnd, "  "), "03:30 PM UTC");
    assert.equal(expectedBackTime(timerEnd, "Mars/Olympus"), "03:30 PM UTC", "a zone the runtime does not know");
    assert.match(expectedBackTime(timerEnd, "Europe/Lisbon"), /^03:30 PM GMT/);
    assert.equal(expectedBackTime(null, "Asia/Ho_Chi_Minh"), NO_TIMER_TIME);
    assert.equal(expectedBackTime("not a time", "Asia/Ho_Chi_Minh"), NO_TIMER_TIME);
    // The fault: the server's own zone, unnamed. This process runs in New York, where that reads 10:30 AM.
    assert.equal(new Date(timerEnd).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), "10:30 AM");
    for (const zone of ["Asia/Ho_Chi_Minh", null]) assert.doesNotMatch(expectedBackTime(timerEnd, zone), /10:30 AM/);
  });

  it("the zone is the traveller's stored one; unreadable or absent gives none (the text then says UTC)", async () => {
    const stored = makeFailClosedClient({ rows: { notification_preferences: [{ user_id: USER, timezone: "Asia/Ho_Chi_Minh" }, { user_id: OTHER, timezone: null }] } });
    assert.equal(await travellerTimeZone(stored, USER), "Asia/Ho_Chi_Minh");
    assert.equal(await travellerTimeZone(stored, OTHER), null);
    assert.equal(await travellerTimeZone(stored, "33333333-3333-4333-8333-333333333333"), null);
    assert.equal(await travellerTimeZone(stored, null), null);
    const broken = makeFailClosedClient({ rows: { notification_preferences: [{ user_id: USER, timezone: "Asia/Ho_Chi_Minh" }] }, failOn: () => ({ message: "timeout", code: "57014" }) });
    assert.equal(await travellerTimeZone(broken, USER), null);
  });
});

describe("repair 4: a category switch that could not be read is told apart from one that is on", () => {
  const allClear = { type: "general" as const, title: "All clear", body: "They are safe.", category: "safe_return" };
  const flagsFail = (ctx: { table: string; eq(col: string): unknown }) =>
    ctx.table === "feature_flags" && String(ctx.eq("flag") ?? "").endsWith("_SAFETY_BLOCK") ? { message: "connection reset", code: "08006" } : null;

  it("unreadable: still suppressed with the pinned reason, and marked as not read; on: suppressed and not marked", async () => {
    const unreadable = await evaluateNotification(makeFailClosedClient({ rows: { feature_flags: [] }, failOn: flagsFail as never }), USER, allClear, { nowMinutes: 720, readOnly: true });
    assert.deepEqual([unreadable.outcome, unreadable.suppressionReason, unreadable.stateUnknown], ["suppressed_safety_filter", "safety_block:safe_return", "category_block"]);
    const on = await evaluateNotification(makeFailClosedClient({ rows: { feature_flags: [{ flag: "COMPASS_SAFE_RETURN_SAFETY_BLOCK", enabled: true }] } }), USER, allClear, { nowMinutes: 720, readOnly: true });
    assert.deepEqual([on.outcome, on.suppressionReason, on.stateUnknown], ["suppressed_safety_filter", "safety_block:safe_return", undefined]);
  });

  it("the retry's gate puts the push back when the switch cannot be read, and ends it only when the switch is on", async () => {
    const notice = { user_id: USER, category: "safe_return", event_type: "telegraph.safety_all_clear" };
    const sent = { title: "All clear", body: "They are safe.", data: {} };
    await assert.rejects(gateRefusesNow(makeFailClosedClient({ rows: { feature_flags: [] }, failOn: flagsFail as never }), USER, notice, sent), RetryCheckUnreadable);
    assert.equal(await gateRefusesNow(makeFailClosedClient({ rows: { feature_flags: [{ flag: "COMPASS_SAFE_RETURN_SAFETY_BLOCK", enabled: true }] } }), USER, notice, sent), GATE_REFUSES_NOW);
  });
});

describe("repair 5: a push outside the router asks the person's own switch and quiet hours before its first send", () => {
  const payload = { title: "Trip invitation", body: "You are invited.", data: { type: "trip_invite", tripId: "33333333-3333-4333-8333-333333333333" } };
  const db = (prefs: Array<Record<string, unknown>>, failOn?: unknown) => makeFailClosedClient({
    rows: { feature_flags: [FLAG_ON], notification_preferences: prefs, notification_category_preferences: [] }, ...(failOn ? { failOn: failOn as never } : {}),
  });
  const allDay = { quiet_hours_enabled: true, quiet_start: "12:00", quiet_end: "12:00" }; // the end is not in it: until 23:59 leaves out the last minute of the day

  it("push off, or quiet hours now: nothing is sent to that person (it used to be delivered)", async () => {
    for (const prefs of [{ user_id: USER, push_enabled: false }, { user_id: USER, push_enabled: true, ...allDay }]) {
      const requests = provider();
      const result = await sendPushWithRetry(db([prefs]), { userId: USER, tokens: [TOKEN] }, payload);
      assert.deepEqual([requests.length, result.sent], [0, 0], JSON.stringify(prefs));
    }
  });

  it("with nothing against it the push goes out, with its expiry; of two recipients only the one who wants it is sent to", async () => {
    const requests = provider();
    const result = await sendPushWithRetry(db([{ user_id: OTHER, push_enabled: false }]), [{ userId: USER, tokens: [TOKEN] }, { userId: OTHER, tokens: [TOKEN_2] }], payload);
    assert.equal(result.sent, 1);
    assert.deepEqual(requests.map((r) => r.map((m) => [m.to, m.ttl])), [[[TOKEN, 15 * 60]]], "a push that names a trip has the ordinary lifetime");
    const bare = provider();
    await sendPushWithRetry(db([]), { userId: USER, tokens: [TOKEN] }, { title: "t", body: "b" });
    assert.equal(bare[0]![0]!.ttl, 5 * 60, "nothing behind it: five minutes");
  });

  it("preferences that cannot be read are not consent; an urgent or admin push is exempt, as in the router", async () => {
    const unreadable = (ctx: { table: string }) => ctx.table === "notification_preferences" ? { message: "timeout", code: "57014" } : null;
    let requests = provider();
    await sendPushWithRetry(db([], unreadable), { userId: USER, tokens: [TOKEN] }, payload);
    assert.equal(requests.length, 0);
    requests = provider();
    await sendPushWithRetry(db([], unreadable), { userId: USER, tokens: [TOKEN] }, payload, { priority: "urgent", category: "safety" });
    assert.equal(requests.length, 1, "exempt: sent although the preferences could not be read");
    // The override is the recipient's own: with it on, an urgent push goes through push off; switched off, it does not.
    requests = provider();
    await sendPushWithRetry(db([{ user_id: USER, push_enabled: false, safety_override: true }]), { userId: USER, tokens: [TOKEN] }, payload, { priority: "urgent", category: "safety" });
    assert.equal(requests.length, 1);
  });

  it("with no database client nothing can be asked and the push goes out as before", async () => {
    const requests = provider();
    await sendPushWithRetry(null, { userId: USER, tokens: [TOKEN] }, payload);
    assert.equal(requests.length, 1);
  });
});

it("pending alarms cannot occupy the cleanup page ahead of an ordinary ended attempt", async () => {
  const old = "2020-01-01T00:00:00.000Z";
  const ended = (id: string, payload: Record<string, unknown>) => ({
    id, delivery_attempt_id: id, status: "failed", attempt_count: 2, updated_at: old, payload,
    last_error: "HTTP 403", "notification_delivery_attempts.channel": "push",
    "notification_delivery_attempts.status": "pending", "notification_delivery_attempts.created_at": old,
  });
  const busy = Array.from({ length: 50 }, (_, i) => ended("a" + i, { alarmOwed: true }));
  const rows = [...busy, ended("z1", {}), ended("z2", { alarmOwed: false })];
  const db = makeFailClosedClient({ evaluateOr: true, rows: {
    push_retry_queue: rows,
    notification_delivery_attempts: rows.map(({ id }) => ({ id, status: "pending" })),
  } });
  assert.equal(await new PushRetryQueue(db)["finishLeftAttempts"](), 2);
});

describe("repair 7: the provider's delayed receipts are read", () => {
  const now = Date.parse("2026-12-20T12:00:00.000Z");
  const sentAt = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const attempt = (id: string, notice: string, tickets: string[], minutesAgo = 20, extra: Record<string, unknown> = {}) => ({
    id, notification_id: notice, user_id: USER, channel: "push", status: "sent", created_at: sentAt(minutesAgo), metadata: { tokenCount: tickets.length, pushTicketAccepted: true, pushTicketIds: tickets, ...extra },
  });
  const notices = [
    { id: "n-sos", category: "safety", event_type: "telegraph.sos" },
    { id: "n-chat", category: "message", event_type: "chat.new" },
  ];
  function world(attempts: Array<Record<string, unknown>>, receipts: Record<string, unknown> | number) {
    const spec: any = { rows: { notification_delivery_attempts: attempts, notifications: notices } };
    const asked: string[][] = [];
    _setTestReceiptsFetch((async (url: unknown, init?: RequestInit) => {
      assert.match(String(url), /\/push\/getReceipts$/, "only the receipts endpoint, never the send endpoint");
      asked.push((JSON.parse(String(init?.body)) as { ids: string[] }).ids);
      return typeof receipts === "number" ? new Response("no", { status: receipts }) : new Response(JSON.stringify({ data: receipts }), { status: 200 });
    }) as typeof fetch);
    const alarms: string[] = [];
    const pages: string[] = [];
    setPushProviderPager((p) => { pages.push(p.key); });
    const writes = (): Array<{ patch: Record<string, any> }> => ((spec.updated?.notification_delivery_attempts ?? []) as Array<Record<string, any>>).map((patch) => ({ patch }));
    return { db: makeFailClosedClient(spec), asked, alarms, pages, writes, run: () => readDueReceipts(makeFailClosedClient(spec), now, (_f, message) => { alarms.push(message); }) };
  }

  it("a full page of active alarm claims cannot hide an older unreported loss", async () => {
    // The filter on a JSON ->> path reads text. The first page is already held by a different pass.
    const loss = (id: string, taken?: string) => ({
      ...attempt(id, "n-sos", ["t1"]), status: "failed",
      metadata: { receiptsReadAt: sentAt(10), alarmOwed: "true", alarmTakenAt: taken },
    });
    const busy = Array.from({ length: RECEIPT_ATTEMPTS_PER_PASS }, (_, i) => loss(String(i), sentAt(1)));
    const db = makeFailClosedClient({ evaluateOr: true, rows: {
      notification_delivery_attempts: [...busy, loss("never claimed"), loss("expired claim", sentAt(3))],
    } });
    const ids: unknown[] = [];
    await reportOwedReceiptAlarms(db, now, ({ id }) => ids.push(id));
    assert.deepEqual(ids.sort(), ["expired claim", "never claimed"]);
  });

  it("every receipt ok: the attempt is marked read and stays sent; one request, to the receipts endpoint", async () => {
    const w = world([attempt("a1", "n-chat", ["t1", "t2"])], { t1: { status: "ok" }, t2: { status: "ok" } });
    assert.deepEqual(await w.run(), { attempts: 1, marked: 1, failed: 0, waiting: 0 });
    assert.deepEqual(w.asked, [["t1", "t2"]]);
    const [write] = w.writes();
    assert.equal(write!.patch.status, undefined, "the status is not touched");
    assert.deepEqual([write!.patch.metadata.receipts, write!.patch.metadata.receiptsReadAt, write!.patch.metadata.pushTicketIds], [{ ok: 2 }, new Date(now).toISOString(), ["t1", "t2"]]);
    assert.deepEqual([w.alarms.length, w.pages.length], [0, 0]);
  });

  it("a safety push no device got: failed, with the lost-alert record and one alarm; an ordinary one: failed, no alarm", async () => {
    const gone = { status: "error", details: { error: "DeviceNotRegistered" } };
    const w = world([attempt("a-sos", "n-sos", ["s1"]), attempt("a-chat", "n-chat", ["c1"])], { s1: gone, c1: gone });
    assert.deepEqual(await w.run(), { attempts: 2, marked: 2, failed: 2, waiting: 0 });
    // N2: the loss of the safety push is stored with its owed mark, and one more write takes the mark off after the alarm.
    const all = w.writes();
    assert.deepEqual(all.map((x) => [x.patch.status, x.patch.metadata.alarmOwed]), [["failed", true], [undefined, undefined], ["failed", undefined]]);
    const writes = all.filter((x) => x.patch.status !== undefined);
    assert.deepEqual(writes.map((x) => [x.patch.status, x.patch.error_message]), [
      ["failed", `${RECEIPTS_ALL_FAILED} (DeviceNotRegistered \u00d7 1)`], ["failed", `${RECEIPTS_ALL_FAILED} (DeviceNotRegistered \u00d7 1)`],
    ]);
    assert.deepEqual(writes.map((x) => x.patch.metadata.operationalFailure), [true, undefined], "only the safety alert is a lost alert");
    assert.equal(w.alarms.length, 1);
    assert.match(w.alarms[0]!, /ALARM .* safety push .* reached no device/);
    assert.equal(w.pages.length, 0, "a dead address is not the provider's fault");
  });

  it("wrong project credentials in a receipt page once, though the tickets had said ok", async () => {
    const bad = { status: "error", details: { error: "InvalidCredentials" } };
    const w = world([attempt("a1", "n-chat", ["t1"]), attempt("a2", "n-sos", ["t2"])], { t1: bad, t2: bad });
    await w.run();
    assert.deepEqual(w.pages, ["project_credentials:InvalidCredentials"], "one page for the cause, not one per push");
    assert.equal(w.alarms.length, 1, "and the SOS that reached nobody raises its alarm");
  });

  it("one device reached, one not: it stays sent and the codes are recorded", async () => {
    const w = world([attempt("a1", "n-sos", ["t1", "t2"])], { t1: { status: "ok" }, t2: { status: "error", details: { error: "DeviceNotRegistered" } } });
    assert.deepEqual(await w.run(), { attempts: 1, marked: 1, failed: 0, waiting: 0 });
    assert.deepEqual([w.writes()[0]!.patch.status, w.writes()[0]!.patch.metadata.receipts, w.alarms.length], [undefined, { ok: 1, errors: { DeviceNotRegistered: 1 } }, 0]);
  });

  it("a receipt the provider does not have yet is waited for, and given up after an hour with the number that never came", async () => {
    const young = world([attempt("a1", "n-chat", ["t1"], 20)], {});
    assert.deepEqual(await young.run(), { attempts: 1, marked: 0, failed: 0, waiting: 1 });
    assert.equal(young.writes().length, 0);
    const old = world([attempt("a1", "n-chat", ["t1"], RECEIPT_GIVE_UP_MS / 60_000 + 1)], {});
    assert.deepEqual(await old.run(), { attempts: 1, marked: 1, failed: 0, waiting: 0 });
    assert.deepEqual([old.writes()[0]!.patch.status, old.writes()[0]!.patch.metadata.receipts], [undefined, { ok: 0, missing: 1 }], "never failed on silence alone");
  });

  it("too young, already read, without tickets, or not sent: not asked about", async () => {
    const w = world([
      attempt("young", "n-chat", ["y"], RECEIPT_WAIT_MS / 60_000 - 1),
      attempt("read", "n-chat", ["r"], 20, { receiptsReadAt: sentAt(1) }),
      { ...attempt("none", "n-chat", [], 20), metadata: { tokenCount: 1 } },
      { ...attempt("pending", "n-chat", ["p"], 20), status: "pending" },
    ], {});
    assert.deepEqual(await w.run(), { attempts: 0, marked: 0, failed: 0, waiting: 0 });
    assert.equal(w.asked.length, 0, "no request when nothing is due");
  });

  it("after a three-day outage records unavailable receipts as unknown without contacting the provider", async () => {
    const w = world([attempt("old", "n-sos", ["lost"], 72 * 60)], {});
    assert.deepEqual(await w.run(), { attempts: 1, marked: 1, failed: 0, waiting: 0 });
    assert.deepEqual([w.asked, w.alarms, w.pages], [[], [], []]);
    const patch = w.writes()[0]!.patch;
    assert.equal(patch.status, undefined);
    assert.equal(patch.metadata.receiptWindowExpired, true);
    assert.deepEqual(patch.metadata.receipts, { ok: 0, missing: 1 });
  });

  it("invalid stored ticket evidence cannot keep valid attempts behind it indefinitely", async () => {
    const w = world([attempt("bad", "n-sos", [""]), attempt("good", "n-chat", ["ok"])], { ok: { status: "ok" } });
    await w.run();
    assert.deepEqual(w.asked, [["ok"]]);
    assert.equal(w.writes().length, 2);
    const invalid = w.writes().find(({ patch }) => patch.metadata.receiptEvidenceInvalid);
    assert.equal(invalid?.patch.metadata.receiptsReadAt, new Date(now).toISOString());
    assert.equal(invalid?.patch.status, undefined);
    assert.deepEqual(w.alarms, []);
  });

  it("the provider does not answer: nothing is marked, a later pass asks again; refused credentials page", async () => {
    const down = world([attempt("a1", "n-sos", ["t1"])], 503);
    assert.equal(await down.run(), null);
    assert.deepEqual([down.writes().length, down.pages.length], [0, 0]);
    const refused = world([attempt("a1", "n-sos", ["t1"])], 401);
    assert.equal(await refused.run(), null);
    assert.deepEqual([refused.writes().length, refused.pages], [0, ["credentials_refused:401"]]);
  });
});

describe("repair 8: smaller faults", () => {
  it("the address filter no longer eats trip titles that start with a number", () => {
    for (const harmless of ["Mai may need assistance during 3 days on the coast.", "10 days in August", "2 nights in Hoi An", "Meet at 7 for the first breakfast"]) {
      assert.equal(redactLocationText(harmless), harmless);
    }
    for (const [address, redacted] of [
      ["Meet me at 123 Main Street tonight", "Meet me at [address removed] tonight"],
      ["12 Nguyen Van Linh Road", "[address removed]"],
      ["she is at 45 Ocean Dr", "she is at [address removed]"],
      ["1600 North East Martin Luther King Boulevard", "[address removed]"],
    ] as const) assert.equal(redactLocationText(address), redacted);
  });

  it("a Buddy safety alert that is no longer open is not retried; open or unreadable, it is", async () => {
    const notice = { user_id: USER, event_type: "rent_buddy.safety_alert_open", source_type: "rent_buddy_safety_event", source_id: "e1" };
    const events = (status: string) => makeFailClosedClient({ rows: { rent_buddy_safety_events: [{ id: "e1", event_status: status }] } });
    assert.equal(await alertNoLongerTrue(events("acknowledged"), notice), BUDDY_ALERT_NOT_OPEN);
    assert.equal(await alertNoLongerTrue(events("resolved"), notice), BUDDY_ALERT_NOT_OPEN);
    assert.equal(await alertNoLongerTrue(events("open"), notice), null);
    assert.equal(await alertNoLongerTrue(makeFailClosedClient({ rows: { rent_buddy_safety_events: [] } }), notice), null, "no such event read: send");
    assert.equal(await alertNoLongerTrue(makeFailClosedClient({ rows: { rent_buddy_safety_events: [{ id: "e1", event_status: "resolved" }] }, failOn: () => ({ message: "timeout", code: "57014" }) }), notice), null, "unreadable: send");
  });

  it("NOTIFICATION_WORKER_EXIT_WHEN_EMPTY: true and false are read in any case; anything else cannot be read", () => {
    assert.deepEqual([undefined, "", "false", " FALSE "].map(workerDrainSetting), [false, false, false, false]);
    assert.deepEqual(["true", "TRUE", " True "].map(workerDrainSetting), [true, true, true]);
    assert.deepEqual(["1", "yes", "on", "0", "tru"].map(workerDrainSetting), ["unreadable", "unreadable", "unreadable", "unreadable", "unreadable"]);
  });

  it("the 'passes are not ending' limit allows for a slow provider: 20 s a request, a pass every 5 s", () => {
    assert.ok(WORKER_ONLY_RETRY_PASSES_EXPECTED >= Math.ceil(20_000 / 5_000) + 1, String(WORKER_ONLY_RETRY_PASSES_EXPECTED));
  });

  it("a server clock that differs from the database's by more than five seconds is said, once a minute", () => {
    const warnings: Array<Record<string, unknown>> = [];
    const warn = (fields: Record<string, unknown>) => { warnings.push(fields); };
    const stored = "2026-12-20T12:00:00.000Z";
    const at = Date.parse(stored);
    assert.equal(warnWhenClocksDiffer(stored, at + CLOCK_DIFFERENCE_WARN_MS, warn), false);
    assert.equal(warnWhenClocksDiffer(stored, at + 46_000, warn), true, "46 s ahead refused every incoming call as too old");
    assert.equal(warnWhenClocksDiffer(stored, at + 47_000, warn), false, "not on every notice");
    assert.equal(warnWhenClocksDiffer(new Date(at + 120_000).toISOString(), at + 62_000 + 46_000, warn), true, "behind is said too, a minute later");
    assert.deepEqual(warnings.map((w) => w.serverAheadMs), [46_000, -12_000]);
    assert.equal(warnWhenClocksDiffer("not a time", at, warn), false);
  });
});

describe("repair 8: a drain is not empty while an alarm for a lost safety push is still owed", () => {
  const nothing: WorkerBacklog = { unstarted: 0, retries: 0, retriesAsked: 0, startedUnconfirmed: 0, alarmsOwed: 0 };
  /** A drain over a scripted backlog: each read takes the next answer, the last one repeats. */
  async function drain(script: Array<WorkerBacklog | null>, limitMs = 1_500): Promise<{ ended: "emptied" | "stopped" | "limit"; reads: number }> {
    let reads = 0;
    const worker = startNotificationWorkerOnly({
      db: () => ({}) as never, exitWhenEmpty: true, pollMs: 10, confirmEmptyAfterMs: 5, reportEveryMs: 0,
      recover: async () => {}, retry: async () => {},
      backlog: async () => script[Math.min(reads++, script.length - 1)]!,
    });
    const ended = await Promise.race([worker.done, new Promise<"limit">((done) => setTimeout(() => done("limit"), limitMs))]);
    if (ended === "limit") await worker.stop(1_000);
    return { ended, reads };
  }

  it("the count is read from failed rows that still carry the owed mark", async () => {
    const counted: string[] = [];
    const db = { from: (table: string) => {
      const filters: string[] = [table];
      const b: any = { select: () => b, is: (c: string) => { filters.push(`is:${c}`); return b; }, not: (c: string) => { filters.push(`not:${c}`); return b; }, in: (c: string) => { filters.push(`in:${c}`); return b; },
        eq: (c: string, v: unknown) => { filters.push(`${c}=${String(v)}`); return b; }, then: (f: (v: unknown) => unknown) => { counted.push(filters.join(" ")); return Promise.resolve({ count: filters.includes("payload->>alarmOwed=true") ? 2 : 0, error: null }).then(f); } };
      return b;
    } };
    assert.deepEqual(await notificationBacklog(db as never), { ...nothing, alarmsOwed: 2 });
    assert.ok(counted.includes("push_retry_queue status=failed payload->>alarmOwed=true"), counted.join(" | "));
  });

  it("owed alarms keep the drain running until a pass has raised them", async () => {
    const owing = { ...nothing, alarmsOwed: 1 };
    assert.equal((await drain([owing], 400)).ended, "limit", "it used to end after about a second with exit 0 and the mark still there");
    const later = await drain([owing, owing, owing, nothing]);
    assert.equal(later.ended, "emptied");
    assert.ok(later.reads >= 5, `two quiet reads after the alarm was raised (${later.reads})`);
  });

  // The review removed each of these protections and no test failed.
  it("unstarted notices alone keep a drain from being empty", async () => {
    assert.equal((await drain([{ ...nothing, unstarted: 1 }], 400)).ended, "limit");
  });
  it("a backlog that cannot be read is never taken as empty", async () => {
    assert.equal((await drain([null], 400)).ended, "limit");
  });
  it("something that appears between the two reads keeps it running: both reads must say empty", async () => {
    const run = await drain([nothing, { ...nothing, retries: 1 }, nothing, { ...nothing, unstarted: 1 }, nothing, nothing]);
    assert.equal(run.ended, "emptied");
    assert.equal(run.reads, 6, "the two interrupted pairs are not believed");
  });
  it("a backlog from a fake of before the owed count (no such field) still drains", async () => {
    const { alarmsOwed: _none, ...older } = nothing;
    assert.equal((await drain([older as WorkerBacklog])).ended, "emptied");
  });
});

describe("review of 2026-12-22, N2: an interim push record is told apart from an outcome", () => {
  it("pending and the three postponed-push records are interim; every final record is an outcome", async () => {
    const { pushAttemptIsInterim, EARLY_CLAIM_RECHECK_SECONDS, UPGRADE_CLAIM_TRIES } = await import("../lib/pushRetryQueue.js");
    const { CATEGORY_FLAG_UNREADABLE } = await import("../services/notifications/NotificationRouter.js");
    assert.equal(pushAttemptIsInterim("pending", "transient failure \u2014 retry requested"), true);
    assert.equal(pushAttemptIsInterim("suppressed", `${CATEGORY_FLAG_UNREADABLE}; queued for retry`), true);
    assert.equal(pushAttemptIsInterim("suppressed", "push switch unreadable; queued for retry"), true);
    assert.equal(pushAttemptIsInterim("failed", "push_tokens_unreadable"), true);
    for (const [status, reason] of [["sent", null], ["failed", "HTTP 403"], ["failed", "queued too long ago to be worth sending"], ["suppressed", "push_disabled"], ["accepted_unconfirmed", null], ["failed", null]] as const) {
      assert.equal(pushAttemptIsInterim(status, reason), false, `${status} ${reason}`);
    }
    // The wait for a notice that is not there yet is the stale-claim time; the renewal is tried more than once.
    assert.deepEqual([EARLY_CLAIM_RECHECK_SECONDS, UPGRADE_CLAIM_TRIES >= 2], [120, true]);
  });
});
