/**
 * One API process for notificationCutover.db.test.ts. Not a test file.
 *
 * It mounts the real notifications router over the real supabase-js client,
 * the service client's readiness check (withV2SchemaCapability) and a real
 * PostgREST gateway, so every read and write is the product's own. It
 * holds nothing durable: killing it is a genuine worker death, and only
 * committed rows and the sink's own records survive.
 *
 * What it can stand for (argv[2], JSON):
 *   writer  "guarded"    the current writer: notification_insert_unless_duplicate.
 *           "unguarded"  an APPROXIMATION of an API process from before 4362
 *                        (4b5491749), not that source: current code whose
 *                        guarded call is answered "function not found" before
 *                        it reaches the gateway. That leaves the plain insert
 *                        and the inline route, which is what the older process
 *                        did; anything else that differed in it is not here.
 *   retry   "current"    the current push retry worker.
 *           "main"       main's retry worker at 9cb623a50, that source itself
 *                        (fixtures/legacyPushRetryQueue.ts).
 *   inbox   "cursor"     the current GET /me/notifications.
 *           "offset"     the list from before the cursor walk
 *                        (fixtures/legacyNotificationInbox.ts).
 *
 * The parent steers it over IPC:
 *   { arm: point, mode, match? }   one-shot, at the next request of that kind; with `match`, at the next one whose
 *                                  query string or body contains that text (a notice's, a person's or a queue row's id),
 *                                  so that a row some earlier case left cannot take the armed request:
 *       hold         stop BEFORE the request, say { at: point }, wait for { release: point }
 *       lose-reply   let the request finish, then fail as a dropped reply
 *       die-before   say { at: point } and SIGKILL before the request
 *       die-after    let the request finish, say { at: point } and SIGKILL
 *       fail500      answer the request with HTTP 500 without sending it; the process goes on
 *       lose-then-fail500   lose-reply for this request, then fail500 for the next one of the kind
 *   { arm: "__stop", mode: "hold" }   tells a retry pass started with { stoppable: true } to stop (as SIGTERM tells the worker-only entry)
 *   { release: point }
 * Points: guarded-store, plain-store, claim, retire, preferences, receipt, push, started, upgraded, turned, claim-end,
 * pending-read, retry-claim, receipts (the provider's receipts endpoint; "receipt" is the inbox's dismissal).
 */
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import { createClient } from "@supabase/supabase-js";
import { withV2SchemaCapability } from "../../lib/capability/v2SchemaCapability.ts";
import { _setTestClient } from "../../lib/http.ts";
import { _setTestFetch } from "../../lib/push.ts";
import { _setTestReceiptsFetch, readDueReceipts } from "../../lib/pushReceipts.ts";
import { PushRetryQueue, _setTestNow, _setTestRetryAlarm, _setTestSendPush } from "../../lib/pushRetryQueue.ts";
import { notificationBacklog, startNotificationWorkerOnly } from "../../lib/notificationWorkerOnly.ts";
import { runNotificationWorker } from "../../scripts/runNotificationWorker.ts";
import notifications from "../../routes/notifications.ts";
import { _markPostgrestBackedForTest } from "../../lib/supabase.ts";
import { insertInAppNotice } from "../../services/notifications/insertInAppNotice.ts";
import { recoverNotificationDispatches } from "../../services/notifications/NotificationDispatch.ts";
import circle from "../../routes/circle.ts";
import { notifySafetySignal } from "../../services/telegraph/safetyNotifications.ts";
import { notifyTrustedCircle } from "../../services/safeReturn/SafeReturnNotificationService.ts";
import type { SafeReturnContact, SafeReturnSession } from "../../services/safeReturn/SafeReturnService.ts";
import { legacyInboxRouter } from "./fixtures/legacyNotificationInbox.ts";
import { PushRetryQueue as MainPushRetryQueue, _setTestNow as _setMainTestNow } from "./fixtures/legacyPushRetryQueue.ts";

interface Config {
  label: string;
  gateway: string;
  serviceKey: string;
  sink: string;
  sessions: string;
  writer: "guarded" | "unguarded";
  inbox: "cursor" | "offset";
  retry?: "current" | "main";
  /** Run the worker-only entry (scripts/runNotificationWorker.ts) instead of a server, and exit with its code. */
  entry?: boolean;
  /** The entry's clock, so that a retry queued a moment ago is due. */
  now?: string;
}
type Mode = "hold" | "lose-reply" | "die-before" | "die-after" | "fail500" | "fail500-all" | "lose-then-fail500" | "off";

const cfg = JSON.parse(process.argv[2] ?? "null") as Config;
function localOrigin(value: string): boolean {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value)) return false;
  return new URL(value).origin === value;
}
if (!process.send || !localOrigin(cfg?.gateway) || !localOrigin(cfg.sink)) {
  throw new Error("notificationCutoverWorker runs only under its local suite");
}
const say = (message: object) => new Promise<void>((done) => process.send!(message, () => done()));

const armed = new Map<string, { mode: Mode; match?: string }>();
const held = new Map<string, () => void>();
let stopAsked = false;
process.on("message", (message: { arm?: string; mode?: Mode; match?: string; release?: string }) => {
  if (message.arm === "__stop") { stopAsked = true; return; }
  if (message.arm && message.mode) { if (message.mode === "off") armed.delete(message.arm); else armed.set(message.arm, { mode: message.mode, match: message.match }); }
  if (message.release) { held.get(message.release)?.(); held.delete(message.release); }
});

/** Runs one outgoing request under whatever the parent armed for its point. */
async function steered(point: string | null, send: () => Promise<Response>, text = ""): Promise<Response> {
  const arming = point ? armed.get(point) : undefined;
  if (!point || !arming || (arming.match !== undefined && !text.includes(arming.match))) return send();
  const mode = arming.mode;
  // "fail500-all" stays armed (every such request is refused, as in a lasting fault) until the point is armed "off".
  if (mode !== "fail500-all") armed.delete(point);
  // The stored call whose reply is lost is followed by a refused one (review of 40bc4882e, N7).
  if (mode === "lose-then-fail500") armed.set(point, { mode: "fail500", match: arming.match });
  if (mode === "hold") {
    const released = new Promise<void>((resolve) => held.set(point, resolve));
    await say({ at: point });
    await released;
    return send();
  }
  // The database refuses this one request (HTTP 500); the process goes on.
  if (mode === "fail500" || mode === "fail500-all") { await say({ at: point }); return new Response(JSON.stringify({ code: "XX000", message: "synthetic failure", details: null, hint: null }), { status: 500, headers: { "content-type": "application/json" } }); }
  if (mode === "die-before") {
    await say({ at: point });
    process.kill(process.pid, "SIGKILL");
    return new Promise<Response>(() => {});
  }
  const response = await send();
  await response.arrayBuffer();
  await say({ at: point });
  if (mode === "die-after") {
    process.kill(process.pid, "SIGKILL");
    return new Promise<Response>(() => {});
  }
  throw new TypeError("fetch failed"); // lose-reply: the database kept it, the caller never heard
}

function pointOf(method: string, path: string, body: string, search = ""): string | null {
  // The two reads and writes a pass makes before it sends: the recovery pass's page of waiting rows, the retry pass's claim.
  if (method === "GET" && path === "/notification_dispatch_pending" && search.includes("notice")) return "pending-read";
  if (method === "PATCH" && path === "/push_retry_queue" && search.includes("next_retry_at") && body.includes('"status":"processing"')) return "retry-claim";
  // A worker that carries out a dead dispatch: its claim renewed (after it looked at the other claims), then its one read of the handoff.
  if (method === "GET" && path === "/notification_dispatch_pending" && search.includes("sender_id")) return "handoff-read";
  if (method === "PATCH" && path === "/push_retry_queue" && /^\{"updated_at":"[^"]+"\}$/.test(body) && search.includes("claim_nonce")) return "renewed";
  if (method === "POST" && path === "/rpc/notification_insert_unless_duplicate") return "guarded-store";
  if (method === "POST" && path === "/notifications") return "plain-store";
  if (method === "POST" && path === "/rpc/notification_dispatch_start") return "claim";
  if (method === "DELETE" && path === "/notification_dispatch_pending") return "retire";
  // A safety push's first dispatch: its started claim stored, turned into the retry, removed.
  if (method === "POST" && path === "/push_retry_queue" && body.includes('"firstDispatch":true')) return "started";
  if (method === "PATCH" && path === "/push_retry_queue" && body.includes('"delivery_attempt_id"')) return "turned";
  // The early claim becomes the started claim proper, just before the provider is asked (claim first, review repair 1).
  if (method === "PATCH" && path === "/push_retry_queue" && body.includes('"asked":true') && body.includes('"firstDispatch":true') && !body.includes('"status"')) return "upgraded";
  if (method === "DELETE" && path === "/push_retry_queue") return "claim-end";
  // A dispatch that sent nothing asks whether another claim answers for the push; the privacy guard reads the sender's setting.
  if (method === "GET" && path === "/push_retry_queue" && search.includes("id=neq.")) return "others-read";
  if (method === "GET" && path === "/location_preferences") return "ghost-read";
  // The whole state of one notice, read before a retry or before a send under a new claim (PushRetryQueue readNotice).
  if (method === "GET" && path === "/notifications" && decodeURIComponent(search).includes("dismissed_at") && decodeURIComponent(search).includes("expires_at")) return "notice-state";
  // A delivery attempt being stored (review of 945d9a31f: a worker that ends a claim with its record not stored).
  if (method === "POST" && path === "/notification_delivery_attempts") return "attempt-store";
  // The retry of a postponed push stored as a row of its own, and the read of the device registry (review of 2026-12-22, N2).
  if (method === "POST" && path === "/push_retry_queue") return "deferred-store";
  // The pass that reports an owed alarm takes the row first; the receipt reader stores a loss (independent tests of 2026-12-22, N1 and N2).
  if (method === "PATCH" && path === "/push_retry_queue" && body.includes('"alarmTakenAt"')) return "alarm-taken";
  if (method === "PATCH" && path === "/notification_delivery_attempts" && body.includes('"receiptsReadAt"') && body.includes('"status":"failed"')) return "receipt-loss";
  if (method === "GET" && path === "/notification_devices") return "devices";
  if (method === "GET" && path === "/notification_preferences") return "preferences";
  if (method === "PATCH" && path === "/notifications" && body.includes("dismissed_at")) return "receipt";
  // The receipt reader's look at the class of the notices whose pushes reached no device (review of 2026-12-22, B4).
  if (method === "GET" && path === "/notifications" && decodeURIComponent(search).includes("select=id,category,event_type")) return "notice-class";
  return null;
}

const gatewayFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input).replace("/rest/v1/", "/"));
  if (url.origin !== cfg.gateway) throw new Error("Unexpected notification test destination");
  const method = (init?.method ?? "GET").toUpperCase();
  if (cfg.writer === "unguarded" && url.pathname === "/rpc/notification_insert_unless_duplicate") {
    return new Response(JSON.stringify({
      code: "PGRST202", details: null, hint: null,
      message: "Could not find the function public.notification_insert_unless_duplicate in the schema cache",
    }), { status: 404, headers: { "content-type": "application/json" } });
  }
  const body = typeof init?.body === "string" ? init.body : "";
  return steered(pointOf(method, url.pathname, body, url.search), () => fetch(url, { ...init, redirect: "error" }), `${decodeURIComponent(url.search)} ${body}`);
};

// The service client's own readiness check, as lib/supabase.ts installs it: a
// call that needs a reviewed migration is refused unless that migration's
// receipt, with the reviewed checksum, is in schema_migration_ledger.
const client = createClient(cfg.gateway, cfg.serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: withV2SchemaCapability(cfg.gateway, gatewayFetch) },
});
// The suite's Auth: one file both workers read on every check, so a session
// ended there is ended for each of them at once.
client.auth.getUser = (async (token?: string) => {
  const sessions = JSON.parse(readFileSync(cfg.sessions, "utf8")) as Record<string, string>;
  const id = token ? sessions[token] : undefined;
  return { data: { user: id ? { id, app_metadata: {}, user_metadata: {} } : null }, error: null };
}) as typeof client.auth.getUser;
_setTestClient(client, true);
if (cfg.writer === "guarded") _markPostgrestBackedForTest(client);

// Expo's endpoint is replaced by the suite's sink, which keeps what it accepted.
_setTestFetch(((_expo: unknown, init?: RequestInit) => steered("push", () => fetch(`${cfg.sink}/push`, {
  method: "POST", redirect: "error",
  headers: { "content-type": "application/json", "x-worker": cfg.label },
  body: init?.body as string,
}))) as typeof fetch);

// So is its receipts endpoint (review repair 7): nothing in this process can reach the provider.
_setTestReceiptsFetch(((_expo: unknown, init?: RequestInit) => steered("receipts", () => fetch(`${cfg.sink}/receipts`, {
  method: "POST", redirect: "error", headers: { "content-type": "application/json", "x-worker": cfg.label }, body: init?.body as string,
}))) as typeof fetch);

if (cfg.entry) {
  // No server and no control port: the entry's own function, its signal handling and its exit code.
  if (cfg.now) { const now = cfg.now; _setTestNow(() => now); }
  process.exit(await runNotificationWorker());
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
app.post("/__control/in-app", async (req, res) => {
  const { error } = await insertInAppNotice(client, req.body);
  res.status(error ? 503 : 200).json({ ok: !error });
});
app.post("/__control/recover", async (_req, res) => {
  try { await recoverNotificationDispatches(client); res.json({ ok: true }); }
  catch (err) { res.status(500).json({ ok: false, error: String(err) }); }
});
// Worker-only mode (owner decision B): the production loop, with this harness's client and sink, until nothing is waiting.
app.post("/__control/worker-only", async (req, res) => {
  const at = typeof req.body?.now === "string" ? req.body.now : null;
  _setTestNow(at ? () => at : null);
  try {
    const worker = startNotificationWorkerOnly({ db: () => client, exitWhenEmpty: true, pollMs: 50 });
    const limit = new Promise<"limit">((done) => setTimeout(() => done("limit"), 20_000));
    const ended = await Promise.race([worker.done, limit]);
    if (ended === "limit") await worker.stop(5_000);
    res.json({ ended, startedUnconfirmed: worker.lastBacklog()?.startedUnconfirmed ?? null });
  } catch (err) { res.status(500).json({ ok: false, error: String(err) }); }
  finally { _setTestNow(null); }
});
// What a drain would still find waiting (worker-only mode's own count).
app.post("/__control/backlog", async (_req, res) => { res.json({ ok: true, backlog: await notificationBacklog(client) }); });
app.post("/__control/retry", async (req, res) => {
  const at = typeof req.body?.now === "string" ? req.body.now : null;
  const old = cfg.retry === "main";
  (old ? _setMainTestNow : _setTestNow)(at ? () => at : null);
  // { stoppable: true }: the pass asks, as the worker-only loop does, whether it was told to stop ({ arm: "__stop" }).
  const stoppable = req.body?.stoppable === true;
  try { await (old ? new MainPushRetryQueue(client) : new PushRetryQueue(client, stoppable ? () => stopAsked : undefined)).processQueue(); res.json({ ok: true }); }
  catch (err) { res.status(500).json({ ok: false, error: String(err) }); }
  finally { (old ? _setMainTestNow : _setTestNow)(null); }
});
// One named pass of the retry worker and nothing else, never a whole tick. Nothing in these two
// passes sends: a send here fails the request. The alarms the pass raised are returned.
app.post("/__control/retry-pass", async (req, res) => {
  const name = req.body?.pass;
  if (name !== "endOverdueSafetyRows" && name !== "reportOwedAlarms") { res.status(400).json({ ok: false }); return; }
  const alarms: Array<{ id: unknown; message: string }> = [];
  _setTestRetryAlarm((fields, message) => { alarms.push({ id: fields.id, message }); });
  _setTestSendPush(async () => { throw new Error("this pass must never ask a provider"); });
  try { await (new PushRetryQueue(client) as unknown as Record<string, () => Promise<void>>)[name]!(); res.json({ ok: true, alarms }); }
  catch (err) { res.status(500).json({ ok: false, error: String(err) }); }
  finally { _setTestRetryAlarm(null); _setTestSendPush(null); }
});
// The provider's delayed receipts, read as the retry worker's housekeeping reads them, at a given time. The alarms it raised are returned.
app.post("/__control/receipts", async (req, res) => {
  const alarms: string[] = [];
  try { res.json({ ok: true, result: await readDueReceipts(client, Date.parse(String(req.body?.now)), (_fields, message) => { alarms.push(message); }), alarms }); }
  catch (err) { res.status(500).json({ ok: false, error: String(err) }); }
});
// The real Safe Return producer: it stores the alert and hands it straight to the router, with no
// audience check, as it does in production. The session is synthetic and exists only in this request.
app.post("/__control/trusted-circle", async (req, res) => {
  const { travellerId, contactId, sessionId } = req.body as { travellerId: string; contactId: string; sessionId: string };
  const now = new Date().toISOString();
  const session = {
    id: sessionId, userId: travellerId, planItemId: null, tripId: null, status: "missed", triggerReason: null, escalationLevel: 1,
    timerStartAt: now, timerEndAt: now, lastPromptAt: null, lastSafeConfirmationAt: null, trustedCircleEnabled: true,
    liveShareEnabled: false, notifyHostEnabled: false, notifyTripCrewEnabled: false, emergencyNote: null, closedAt: null, createdAt: now, updatedAt: now,
  } as SafeReturnSession;
  const contact = { id: sessionId, sessionId, contactUserId: contactId, contactName: null, contactMethod: "in_app" } as unknown as SafeReturnContact;
  try { res.json({ ok: true, outcome: await notifyTrustedCircle(client, session, [contact]) }); }
  catch (err) { res.status(500).json({ ok: false, error: String(err) }); }
});
// The real producer of a conversation's help request and ALL CLEAR: it reads the roster and the
// blocks, stores one notice per member and hands each straight to the router.
app.post("/__control/safety-signal", async (req, res) => {
  try { res.json({ ok: true, outcome: await notifySafetySignal(client, { ...req.body, nowMs: Date.now() }, { retryDelaysMs: [] }) }); }
  catch (err) { res.status(500).json({ ok: false, error: String(err) }); }
});
// The real circle routes, for POST /circle/contexts/:type/:id/need-help.
app.use("/api", circle);
if (cfg.inbox === "offset") app.use("/api", legacyInboxRouter());
app.use("/api", notifications);

const server = app.listen(0, "127.0.0.1", () => {
  void say({ ready: (server.address() as AddressInfo).port });
});
