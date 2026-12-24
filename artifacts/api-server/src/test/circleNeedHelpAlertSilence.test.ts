/**
 * POST /circle/contexts/:type/:id/need-help — the emergency alert could reach
 * nobody, and nothing anywhere said so.
 *
 * ── THE DEFECT ──────────────────────────────────────────────────────────────
 * The host-alert block resolved the context host with two data-only reads and
 * ended in a bare `catch {}`:
 *
 *     const { data: trip } = await sc.from("trips").select("owner_id")…
 *     hostId = (trip as any)?.owner_id ?? null;
 *     …
 *     if (hostId && hostId !== user.id) { await sendCircleNotifications(…) }
 *     } catch { /* non-fatal — safety alert must never silently break … *␘/ }
 *
 * supabase-js RESOLVES on a database error, so an unreadable `trips` (or
 * `events`) produced `hostId = null`, the `if` skipped the alert entirely, and
 * the `catch` recorded nothing — it could not, because nothing was thrown. The
 * host alert for a member who pressed "I need help" vanished, and the only
 * artefact of the whole thing was a 200 saying "Your circle has been notified."
 * The comment claimed the alert must never break the response SILENTLY; the
 * silence was the bug.
 *
 * ── WHAT IS AND IS NOT FIXED HERE ──────────────────────────────────────────
 * The fire-and-forget POSTURE is unchanged on purpose: this is an emergency
 * path and the response must not wait on a push. The `circle_presence` row
 * (needs_help = true) is written and error-checked BEFORE the response, but the
 * other members never read the call there; what changes is that a failed host lookup now
 * raises, lands in the file's own `logCircleFanoutFailure`, and is recorded at
 * ERROR instead of evaporating.
 *
 * ── WHAT MAKES THESE ASSERTIONS MEAN SOMETHING ──────────────────────────────
 *   - The alert is DETACHED, so the assertion cannot be made on the response.
 *     The test captures the request logger's calls and polls to a deadline; the
 *     readable case asserts that NO fan-out failure is logged, so "a log line
 *     appeared" cannot be satisfied by unrelated noise.
 *   - Both cases assert the response is an unchanged 200: the direction must
 *     NOT change, and a fix that started refusing would be wrong. Until
 *     2026-12-18 both also pinned `acknowledged: true`, on purpose. The owner
 *     then decided that `acknowledged` is true only when a host was alerted,
 *     because installed apps show their success text ("Alerting your host" since 2026-12-19) for any true and
 *     "Alert not sent" otherwise. The failed-read case below now asserts false.
 *   - The `trips` read is failed on its own; `circle_presence` and
 *     `trip_members` keep working, so the 200 above proves the handler ran its
 *     real path and the log came from the host lookup specifically.
 *   - `profiles` is never failed wholesale (requireUser's account_status read).
 *
 * Runtime: node:test. The verdict is the exit code.
 * Run: node --import tsx/esm --test src/test/circleNeedHelpAlertSilence.test.ts
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";

const USER = "aaaaaaaa-0f0f-0f0f-0f0f-0f0f0f0f0f0f";
const TRIP = "bbbbbbbb-0f0f-0f0f-0f0f-0f0f0f0f0f0f";
const HOST = "cccccccc-0f0f-0f0f-0f0f-0f0f0f0f0f0f";

const DB_ERROR = { code: "XX000", message: "internal error: relation unavailable" };

/** Every `req.log.error(...)` message seen since the last reset. */
let errorLogs: string[] = [];

/** Notices the fake stored, and how many of the next notice inserts it refuses. */
let storedNotices: Array<Record<string, unknown>> = [];
let failNoticeInserts = 0;
/** How many of the next notice inserts are stored while their reply is lost. */
let loseNoticeReplies = 0;
/** How many of the next reads of a notice by its id fail, and what a refused insert of a stored id answers. */
let failNoticeReadBacks = 0;
/** How many reads of a notice by its id were made, and whose notice a read answers (default: as stored). */
let noticeReadBacks = 0;
/** How long a notice insert takes to answer. */
let noticeInsertDelayMs = 0;
let readBackOwner: string | null = null;
/** Who hosts the trip; null for a trip with no host on record. */
let tripOwner: string | null = HOST;
const REACHABLE_HOST = { pushSwitch: "on" as "on" | "off" | "unreadable", status: "active", addresses: ["ExponentPushToken[host1]"], legacyAddress: null as string | null, prefs: null as Record<string, unknown> | null, devicesUnreadable: false };
let host = { ...REACHABLE_HOST };
let slowReads: { table: string; ms: number } | null = null;

function makeClient(o: { failReads?: string[] }) {
  const failReads = new Set(o.failReads ?? []);
  const builder = (table: string): any => {
    let op = "select";
    let written: Record<string, unknown> | null = null;
    const eq: Record<string, unknown> = {};
    const settle = () => {
      // The host's notice is the one write this file follows: it is stored, or refused on request.
      // Its id is a primary key: a second insert of the same id is refused, as the database refuses it.
      if (op === "insert" && table === "notifications") {
        if (failNoticeInserts > 0) { failNoticeInserts--; return { data: null, error: DB_ERROR }; }
        if (written?.id && storedNotices.some((n) => n.id === written!.id)) return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
        const row = { id: `00000000-0000-4000-8000-${String(storedNotices.length + 1).padStart(12, "0")}`, created_at: new Date().toISOString(), ...written };
        storedNotices.push(row);
        if (loseNoticeReplies > 0) { loseNoticeReplies--; return { data: null, error: { message: "connection reset" } }; }
        return { data: row, error: null };
      }
      if (op === "select" && table === "notifications" && typeof eq.id === "string") {
        noticeReadBacks++;
        if (failNoticeReadBacks > 0) { failNoticeReadBacks--; return { data: null, error: DB_ERROR }; }
        if (readBackOwner) { const n = storedNotices.find((x) => x.id === eq.id); return { data: n ? { ...n, user_id: readBackOwner } : null, error: null }; }
        return { data: storedNotices.find((n) => n.id === eq.id) ?? null, error: null };
      }
      if (op !== "select") return { data: null, error: null };
      if (failReads.has(table)) return { data: null, error: DB_ERROR };
      // The host, as the reach check reads them (lib/needHelpReach.ts). By default a push can reach the host.
      if (table === "feature_flags") return host.pushSwitch === "unreadable" ? { data: null, error: DB_ERROR } : { data: { enabled: host.pushSwitch === "on" }, error: null };
      if (table === "notification_devices") return host.devicesUnreadable ? { data: null, error: DB_ERROR } : { data: host.addresses.map((push_token) => ({ push_token })), error: null };
      if (table === "notification_preferences") return { data: host.prefs, error: null };
      if (table === "profiles" && eq.id === HOST && tripOwner === HOST) return { data: { id: HOST, account_status: host.status, expo_push_token: host.legacyAddress }, error: null };
      if (table === "profiles") return { data: { id: USER, account_status: "active", handle: "u", name: null, display_name: null }, error: null };
      if (table === "trip_members") return { data: { user_id: USER, role: "member", status: "accepted", trip_id: TRIP }, error: null };
      if (table === "trips") return { data: { owner_id: tripOwner, title: "Trip" }, error: null };
      return { data: null, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (typeof prop === "symbol") return undefined;
        const slow = async () => { if (op === "insert" && table === "notifications" && noticeInsertDelayMs > 0) await new Promise((r) => setTimeout(r, noticeInsertDelayMs)); if (op === "select" && slowReads?.table === table) await new Promise((r) => setTimeout(r, slowReads!.ms)); return settle(); };
        if (prop === "then") return (res: any, rej: any) => slow().then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return () => slow();
        if (prop === "insert" || prop === "update" || prop === "upsert" || prop === "delete") {
          return (...a: any[]) => { if (op === "select") { op = String(prop); written = a[0] ?? null; } return b; };
        }
        if (prop === "eq") return (col: string, val: unknown) => { eq[col] = val; return b; };
        return (..._a: any[]) => b;
      },
    });
    return b;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    from: (table: string) => builder(table),
  } as any;
}

function install(o: { failReads?: string[]; failNoticeInserts?: number; loseNoticeReplies?: number; failNoticeReadBacks?: number }) {
  storedNotices = []; failNoticeInserts = o.failNoticeInserts ?? 0; loseNoticeReplies = o.loseNoticeReplies ?? 0; failNoticeReadBacks = o.failNoticeReadBacks ?? 0; noticeReadBacks = 0; readBackOwner = null; noticeInsertDelayMs = 0; tripOwner = HOST; host = { ...REACHABLE_HOST };
  const c = makeClient(o);
  _setTestClient(c, true);
  _setTestServiceClient(c);
}

let server: http.Server;
let baseUrl: string;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.log = {
      error: (...args: any[]) => { errorLogs.push(args.map((a) => (typeof a === "string" ? a : "")).join(" ")); },
      warn: () => {}, info: () => {}, debug: () => {},
    };
    next();
  });
  const { default: circleRouter } = await import("../routes/circle.js");
  app.use(circleRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

beforeEach(() => { errorLogs = []; });

function post(path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = "{}";
    const req = http.request(
      `${baseUrl}${path}`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer t",
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => { raw += c; });
        res.on("end", () => {
          let parsed: any = null;
          try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

/** The alert is detached from the response, so poll rather than assume timing. */
async function waitForLog(match: RegExp, ms = 1500): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (errorLogs.some((l) => match.test(l))) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

const PATH = `/circle/contexts/trip/${TRIP}/need-help`;

describe("POST /circle/contexts/trip/:id/need-help — the host alert", () => {
  it("host readable: 200 acknowledged and NO fan-out failure is logged", async () => {
    install({});
    const r = await post(PATH);
    assert.equal(r.status, 200);
    assert.equal(r.body.acknowledged, true);
    // Give the detached block the same amount of time the failing case gets,
    // then assert silence. Without this, "a log line appeared" in the next test
    // could be ambient noise rather than the new signal.
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(errorLogs.some((l) => /need-help host alert/i.test(l)), false, errorLogs.join(" | "));
  });

  it("trips read FAILS: response is unchanged, but the lost alert IS recorded", async () => {
    install({ failReads: ["trips"] });
    const r = await post(PATH);
    // Still 200, and the presence row committed. `acknowledged` is false since the owner's
    // decision of 2026-12-18 (see the header): no host was alerted, and the installed app
    // shows "Alert not sent" for it. The log still records the lost alert.
    assert.equal(r.status, 200);
    assert.equal(r.body.acknowledged, false);
    assert.equal(await waitForLog(/need-help host alert FAILED/i), true, errorLogs.join(" | "));
  });
});

// ── TM-create (testing mode, 2026-09-29): the success message says what happened ─
// The route alerts the context HOST only (the block above, and its own comment:
// "a host-action alert, not a broadcast"), yet answered "Your circle has been
// notified". The client's own copy speaks of the host only ("Alerting your host")
// (CheckInActions.needHelp.component.test.tsx); the server's message now agrees
// with it instead of claiming a broadcast that never happens.
describe("POST /circle/contexts/trip/:id/need-help — the message is honest", () => {
  it("names the host as the one alerted, and never claims the circle was notified", async () => {
    install({});
    const r = await post(PATH);
    assert.equal(r.status, 200);
    assert.equal(r.body.acknowledged, true);
    assert.equal(typeof r.body.message, "string");
    assert.match(r.body.message, /\bhost\b/i);
    assert.doesNotMatch(r.body.message, /circle has been notified/i);
    assert.doesNotMatch(r.body.message, /\b(everyone|all members|your circle) (has|have) been (notified|alerted)/i);
    await new Promise((res) => setTimeout(res, 300));
  });
});

// ── Review of 77eb62e79: a need-help request whose notice could not be stored ──
// `if (row) await router.route(row)` had no else. A notice that failed to store once left no
// notice, no push, no retry and no log line, and the asker was told the host was being alerted.
describe("POST /circle/contexts/trip/:id/need-help — the host's notice", () => {
  it("is stored for the host with the asker as its actor, and the response says the host is being alerted", async () => {
    install({});
    const r = await post(PATH);
    assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted], [200, true, true]);
    assert.match(r.body.message, /alerting your host/i);
    assert.equal(storedNotices.length, 1);
    // The actor is what a late push retry reads blocks against. Without it the retry checks nobody.
    assert.deepEqual([storedNotices[0]!.user_id, storedNotices[0]!.actor_id, storedNotices[0]!.event_type], [HOST, USER, "circle.need_help_host_alert"]);
  });

  it("a store that fails twice is tried a third time: the host is alerted and nothing is logged as lost", async () => {
    install({ failNoticeInserts: 2 });
    const r = await post(PATH);
    assert.deepEqual([r.status, r.body.hostAlerted, storedNotices.length], [200, true, 1]);
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(errorLogs.some((l) => /need-help host alert FAILED/i.test(l)), false, errorLogs.join(" | "));
  });

  it("a store that keeps failing is logged as a lost alert, and the asker is not told the host is being alerted", async () => {
    install({ failNoticeInserts: 99 });
    const r = await post(PATH);
    // Still 200, and the presence row is written, though nobody else reads the call there. Not acknowledged:
    // the installed app shows "Alert not sent" for that (owner decision 2026-12-18).
    assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted, storedNotices.length], [200, false, false, 0]);
    assert.doesNotMatch(r.body.message, /alerting your host/i);
    assert.match(r.body.message, /could not alert your host/i); assert.doesNotMatch(r.body.message, /circle/i);
    assert.equal(errorLogs.some((l) => /need-help host alert FAILED/i.test(l)), true, "logged before the response, not after");
  });

  it("an unreadable host is answered the same honest way", async () => {
    install({ failReads: ["trips"] });
    const r = await post(PATH);
    assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted], [200, false, false]);
    assert.doesNotMatch(r.body.message, /alerting your host/i);
  });
});

// ── Owner decision K (2026-12-18): the answer says WHY the host was not alerted ──
// The app words each case itself and offers "Try Again" for `not_sent` only.
describe("POST /circle/contexts/trip/:id/need-help — the reason for the app to word", () => {
  // This file sends more than the route's 20 requests a minute for one person; the limit is not what is tested here.
  beforeEach(async () => { (await import("../lib/rateLimit.js"))._resetRateLimit("circle_need_help", USER); });
  after(async () => { (await import("../lib/rateLimit.js"))._resetRateLimit("circle_need_help", USER); });
  it("stored: no reason", async () => {
    install({});
    const r = await post(PATH);
    assert.deepEqual([r.body.acknowledged, r.body.reason], [true, null]);
  });

  it("no host on record: no_host; the asker hosts the trip: requester_is_host; neither is acknowledged", async () => {
    install({});
    tripOwner = null;
    const none = await post(PATH);
    assert.deepEqual([none.status, none.body.acknowledged, none.body.reason, storedNotices.length], [200, false, "no_host", 0]);
    assert.doesNotMatch(none.body.message, /alerting your host/i);
    install({});
    tripOwner = USER;
    const self = await post(PATH);
    assert.deepEqual([self.status, self.body.acknowledged, self.body.reason, storedNotices.length], [200, false, "requester_is_host", 0]);
  });

  it("a store that plainly failed, or a host that could not be looked up: not_sent, the one case a second press can help", async () => {
    install({ failNoticeInserts: 99 });
    assert.equal((await post(PATH)).body.reason, "not_sent");
    install({ failReads: ["trips"] });
    assert.equal((await post(PATH)).body.reason, "not_sent");
  });

  it("a store nobody could confirm, or one still running at the time limit: delivery_uncertain, never not_sent", async () => {
    const { NEED_HELP_CONFIRM } = await import("../routes/circle.js");
    NEED_HELP_CONFIRM.waitMs = 20;
    try {
      install({ loseNoticeReplies: 99, failNoticeReadBacks: 99 });
      const unconfirmed = await post(PATH);
      assert.deepEqual([unconfirmed.body.acknowledged, unconfirmed.body.reason], [false, "delivery_uncertain"]);
      NEED_HELP_CONFIRM.limitMs = 40;
      install({});
      noticeInsertDelayMs = 200;
      const late = await post(PATH);
      assert.deepEqual([late.body.acknowledged, late.body.reason], [false, "delivery_uncertain"]);
      await new Promise((r) => setTimeout(r, 300));
    } finally { NEED_HELP_CONFIRM.waitMs = 1_000; NEED_HELP_CONFIRM.limitMs = 5_000; noticeInsertDelayMs = 0; }
  });

  // Review of 352c344f1 (high): "stored" was answered as "alerted" although no push could arrive.
  for (const [name, change] of [
    ["no push address at all", { addresses: [] }],
    ["only an address the provider client would not send to", { addresses: ["not-a-push-address"] }],
    ["push switched off for everyone", { pushSwitch: "off" }],
    ["push off and the safety override off", { prefs: { push_enabled: false, safety_override: false } }],
    ["an account that is not active", { status: "deactivated" }],
  ] as const) {
    it(`a host no push can reach (${name}): host_unreachable, not acknowledged, and the in-app notice is still stored`, async () => {
      install({});
      host = { ...host, ...(change as object) };
      const r = await post(PATH);
      assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted, r.body.reason, storedNotices.length], [200, false, false, "host_unreachable", 1]);
      assert.match(r.body.message, /can't receive alerts right now/);
    });
  }

  it("every unreachable host gets the same answer, so the asker learns nothing about which reason it was", async () => {
    const answers: string[] = [];
    for (const change of [{ addresses: [] }, { pushSwitch: "off" as const }, { prefs: { push_enabled: false, safety_override: false } }, { status: "deactivated" }]) {
      install({});
      host = { ...host, ...change };
      answers.push(JSON.stringify((await post(PATH)).body));
    }
    assert.equal(new Set(answers).size, 1, answers.join(" | "));
  });

  it("push off with the safety override on, or only the old profile address: a push can go, so the host is being alerted", async () => {
    install({});
    host = { ...host, prefs: { push_enabled: false, safety_override: true } };
    assert.deepEqual([(await post(PATH)).body.acknowledged], [true]);
    install({});
    host = { ...host, addresses: [], legacyAddress: "ExponentPushToken[old1]" };
    assert.deepEqual([(await post(PATH)).body.acknowledged], [true]);
  });

  it("a push switch or an address list that cannot be read: delivery_uncertain, neither 'alerted' nor 'not sent'", async () => {
    install({});
    host = { ...host, pushSwitch: "unreadable" };
    const a = await post(PATH);
    assert.deepEqual([a.body.acknowledged, a.body.reason, storedNotices.length], [false, "delivery_uncertain", 1]);
    install({});
    host = { ...host, devicesUnreadable: true };
    const b = await post(PATH);
    assert.deepEqual([b.body.acknowledged, b.body.reason], [false, "delivery_uncertain"]);
  });

  it("the message never contradicts the reason", async () => {
    install({}); tripOwner = USER;
    assert.doesNotMatch((await post(PATH)).body.message, /alerting your host/i);
    install({}); host = { ...host, pushSwitch: "unreadable" };
    const uncertain = (await post(PATH)).body.message as string;
    assert.match(uncertain, /could not confirm/);
    assert.doesNotMatch(uncertain, /could not alert your host/);
  });

  it("the whole host step has one time limit: a host lookup that does not answer is 'not sent', inside the limit", async () => {
    const { NEED_HELP_CONFIRM } = await import("../routes/circle.js");
    NEED_HELP_CONFIRM.stepLimitMs = 150;
    try {
      install({});
      slowReads = { table: "trips", ms: 2_000 };
      const started = Date.now();
      const r = await post(PATH);
      assert.deepEqual([r.status, r.body.acknowledged, r.body.reason, storedNotices.length], [200, false, "not_sent", 0]);
      assert.ok(Date.now() - started < 1_500, `answered after ${Date.now() - started} ms`);
    } finally { NEED_HELP_CONFIRM.stepLimitMs = 8_000; slowReads = null; }
  });

  it("the six outcomes and their reasons, as the app reads them", async () => {
    const { NEED_HELP_REASON } = await import("../routes/circle.js");
    assert.deepEqual(NEED_HELP_REASON, { stored: null, self: "requester_is_host", no_host: "no_host", nobody: "not_sent", uncertain: "delivery_uncertain", unreachable: "host_unreachable" });
  });
});

// ── Review of e52e6e9b9: a stored notice whose reply was lost ────────────────
// Each try made a new notice. One lost reply left the host two notices; three left three, and
// the asker was told the host could not be alerted.
describe("POST /circle/contexts/trip/:id/need-help — one notice, however many tries", () => {
  it("every try writes the same notice id", async () => {
    install({ failNoticeInserts: 2 });
    const r = await post(PATH);
    assert.deepEqual([r.status, r.body.hostAlerted, storedNotices.length], [200, true, 1]);
    // The fake numbers a notice that arrives without an id (…0001); a random v4 id came from the route.
    assert.match(String(storedNotices[0]!.id), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "the route names the notice; the database does not");
    assert.notEqual(storedNotices[0]!.id, "00000000-0000-4000-8000-000000000001");
  });

  it("stored with its reply lost once: the host holds ONE notice and the asker is told the host is being alerted", async () => {
    install({ loseNoticeReplies: 1 });
    const r = await post(PATH);
    assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted, storedNotices.length], [200, true, true, 1]);
    assert.deepEqual([storedNotices[0]!.user_id, storedNotices[0]!.actor_id], [HOST, USER]);
  });

  it("stored with its reply lost on every try: still one notice, and still an honest 'alerting your host'", async () => {
    install({ loseNoticeReplies: 99 });
    const r = await post(PATH);
    assert.deepEqual([r.status, r.body.hostAlerted, storedNotices.length], [200, true, 1]);
    assert.match(r.body.message, /alerting your host/i);
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(errorLogs.some((l) => /need-help host alert FAILED/i.test(l)), false, errorLogs.join(" | "));
  });
});

// ── Review of 7ef9e4962 ──────────────────────────────────────────────────────
describe("POST /circle/contexts/trip/:id/need-help — a store nobody could confirm", () => {
  it("every reply lost and every read-back failed: the notice is read once more, found and pushed", async () => {
    const { NEED_HELP_CONFIRM } = await import("../routes/circle.js");
    NEED_HELP_CONFIRM.waitMs = 20;
    try {
      // Three tries, three failed read-backs; the fourth read, after the wait, answers.
      install({ loseNoticeReplies: 99, failNoticeReadBacks: 3 });
      const r = await post(PATH);
      assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted, storedNotices.length], [200, true, true, 1]);
      assert.equal(errorLogs.some((l) => /need-help host alert/i.test(l)), false, errorLogs.join(" | "));
    } finally { NEED_HELP_CONFIRM.waitMs = 1_000; }
  });

  it("still unreadable after the wait: the log says it could not be confirmed, not that it reached nobody", async () => {
    const { NEED_HELP_CONFIRM } = await import("../routes/circle.js");
    NEED_HELP_CONFIRM.waitMs = 20;
    try {
      install({ loseNoticeReplies: 99, failNoticeReadBacks: 99 });
      const r = await post(PATH);
      assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted, storedNotices.length], [200, false, false, 1]);
      assert.equal(errorLogs.some((l) => /could not be confirmed/i.test(l)), true, errorLogs.join(" | "));
      assert.equal(errorLogs.some((l) => /reached NOBODY/.test(l)), false, "the host may hold the notice");
    } finally { NEED_HELP_CONFIRM.waitMs = 1_000; }
  });

  // Review of 42928f715.
  it("the late read is made only after a read-back failed: a store that plainly fails is read three times, not four", async () => {
    install({ failNoticeInserts: 99 });
    const r = await post(PATH);
    assert.deepEqual([r.body.acknowledged, noticeReadBacks], [false, 3]);
    assert.equal(errorLogs.some((l) => /reached NOBODY/.test(l)), true);
  });

  it("the time limit reached first: the log says the store is still trying, not that the alert reached nobody; the notice is still stored", async () => {
    const { NEED_HELP_CONFIRM } = await import("../routes/circle.js");
    NEED_HELP_CONFIRM.limitMs = 40;
    try {
      install({});
      noticeInsertDelayMs = 200;
      const r = await post(PATH);
      assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted], [200, false, false], "the answer to the person stays as it is");
      assert.equal(errorLogs.some((l) => /not confirmed within its time limit .* still trying/.test(l)), true, errorLogs.join(" | "));
      assert.equal(errorLogs.some((l) => /reached NOBODY/.test(l)), false);
      await new Promise((res) => setTimeout(res, 300));
      assert.equal(storedNotices.length, 1, "the late notice is stored");
    } finally { NEED_HELP_CONFIRM.limitMs = 5_000; noticeInsertDelayMs = 0; }
  });

  it("a notice found under the id but for somebody else is not taken as the host's", async () => {
    install({ loseNoticeReplies: 99 });
    readBackOwner = "eeeeeeee-0f0f-0f0f-0f0f-0f0f0f0f0f0f";
    const r = await post(PATH);
    assert.deepEqual([r.status, r.body.acknowledged, r.body.hostAlerted], [200, false, false]);
  });

  it("a 'duplicate' answer counts as stored only when the notice is there", async () => {
    const { storeNeedHelpHostAlert } = await import("../routes/circle.js");
    // A client whose guarded insert answers "duplicate" (as a consent rule could) and stores nothing.
    const reads: string[] = [];
    const client = {
      rpc: async () => ({ data: { outcome: "duplicate", reason: "consent_withheld" }, error: null }),
      from: (table: string) => { const b: any = new Proxy({}, { get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: table === "notifications" ? null : [], error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return async () => { reads.push(table); return { data: null, error: null }; };
        return () => b;
      } }); return b; },
    };
    const pushed: unknown[] = [];
    await assert.rejects(
      storeNeedHelpHostAlert(client, HOST, { actor: "Asker", contextTitle: "Trip", contextType: "trip", contextId: TRIP }, USER, (row) => { pushed.push(row); }, 4_000),
      /could not be stored after 3 tries \(duplicate\)/);
    assert.equal(pushed.length, 0);
    assert.ok(reads.includes("notifications"), "the notice was looked for");
  });
});

describe("storeNeedHelpHostAlert — the asker does not wait on a slow store", () => {
  /** A client whose notice insert takes `ms`. Everything else answers nothing. */
  function slowClient(ms: number, stored: Array<Record<string, unknown>>) {
    const from = (table: string) => {
      let op = "select"; let written: Record<string, unknown> | null = null;
      const answer = async () => {
        if (table === "notifications" && op === "insert") {
          await new Promise((res) => setTimeout(res, ms));
          const row = { created_at: new Date().toISOString(), ...written };
          stored.push(row);
          return { data: row, error: null };
        }
        return { data: null, error: null };
      };
      const b: any = new Proxy({}, { get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => answer().then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return () => answer();
        if (prop === "insert") return (row: Record<string, unknown>) => { op = "insert"; written = row; return b; };
        return () => b;
      } });
      return b;
    };
    return { from, rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }) };
  }
  const PARAMS = { actor: "Asker", contextTitle: "Trip", contextType: "trip", contextId: "33333333-3333-4333-8333-333333333333" };

  it("gives up after its limit, and a notice stored later is still handed to the push", async () => {
    const { storeNeedHelpHostAlert } = await import("../routes/circle.js");
    const stored: Array<Record<string, unknown>> = [];
    const pushed: unknown[] = [];
    const started = Date.now();
    // Review of 42928f715: at the limit the store step is still running, so the error says so
    // (`stillTrying`) and the route logs that text, not "reached NOBODY".
    await assert.rejects(storeNeedHelpHostAlert(slowClient(250, stored), HOST, PARAMS, USER, (row) => { pushed.push(row); }, 60),
      (err: Error & { stillTrying?: boolean }) => /not stored within 60 ms/.test(err.message) && err.stillTrying === true);
    assert.ok(Date.now() - started < 200, "the caller is answered at the limit, not when the database answers");
    assert.equal(pushed.length, 0);
    await new Promise((res) => setTimeout(res, 400));
    assert.deepEqual([stored.length, pushed.length], [1, 1], "the late notice is pushed once");
  });

  it("inside its limit it resolves once the notice is stored and handed over", async () => {
    const { storeNeedHelpHostAlert } = await import("../routes/circle.js");
    const stored: Array<Record<string, unknown>> = [];
    const pushed: unknown[] = [];
    await storeNeedHelpHostAlert(slowClient(10, stored), HOST, PARAMS, USER, (row) => { pushed.push(row); }, 2_000);
    assert.deepEqual([stored.length, pushed.length], [1, 1]);
  });
});

// Review of 923fe290f. The app words a 5xx of ours as "Alert status unknown" unless its error is
// one the route writes BEFORE it looks for the host (needHelpCopy.ts BEFORE_HOST_STEP). This pins
// that the app's list is exactly the route's 5xx refusals before the host step, so a refusal added
// there later cannot silently be worded as unknown, nor one after it as "not sent".
describe("need-help: the 5xx refusals before the host step are the ones the app calls 'not sent'", () => {
  it("the route's list and the app's list are the same", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync(new URL("../routes/circle.ts", import.meta.url), "utf8");
    const start = route.indexOf('router.post("/circle/contexts/:type/:id/need-help"');
    const hostStep = route.indexOf("let hostAlert: NeedHelpHostAlert", start);
    const end = route.indexOf("\nrouter.", hostStep);
    assert.ok(start > 0 && hostStep > start && end > hostStep, "the route and its host step are found");
    const http = readFileSync(new URL("../lib/http.ts", import.meta.url), "utf8");
    const statusOf = (code: string) => Number(new RegExp(`^\\s*${code}: (\\d+),`, "m").exec(http)?.[1]);
    const codes = (text: string) => [...text.matchAll(/sendError\(res, "([a-z_]+)"/g)].map((m) => m[1]);
    const before = [...new Set(codes(route.slice(start, hostStep)).filter((c) => statusOf(c) >= 500))].sort();
    const app = readFileSync(new URL("../../../../travel-buddy-standalone/src/components/circle/needHelpCopy.ts", import.meta.url), "utf8");
    const listed = /BEFORE_HOST_STEP[^=]*= new Set\(\[([^\]]*)\]/.exec(app)?.[1].split(",").map((x) => x.trim().replace(/'/g, "")).sort();
    assert.deepEqual(listed, before);
    assert.deepEqual(before, ["db_error", "server_not_configured"]);
    // After the host step began the route writes no refusal of its own: it always answers 200 with a reason.
    assert.deepEqual(codes(route.slice(hostStep, end)), []);
  });
});
