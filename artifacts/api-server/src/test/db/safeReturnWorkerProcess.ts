/**
 * One API process with the Safe Return routes and its background job, as its own operating-system
 * process, so that safeReturnWorkerRestart.db.test.ts can kill it. Not a test file.
 *
 * It keeps nothing: only committed rows and what the push provider's stand-in received outlive it.
 * Reads and writes are the product's own, through supabase-js and the suite's local PostgREST. It
 * dials the two loopback addresses it was given, and no other.
 *
 * The parent asks over IPC:
 *   { stop: point, when }   once: at the next request of that kind, before it leaves or after its
 *                           answer came, say { at: point } and wait. The parent then kills this
 *                           process, or sends { release: point }.
 *   { ask, run, now? }      "sweep"    one pass of the missed check-in job
 *                           "publish"  one pass of the start receipts
 *                           "push"     one pass of the push queue, at the time `now`
 *                           "award"    one pass that finishes the stamps of started timers
 */
import type { AddressInfo } from "node:net";
import express from "express";

import { _setTestClient } from "../../lib/http.ts";
import { _setTestFetch } from "../../lib/push.ts";
import { PushRetryQueue, _setTestNow } from "../../lib/pushRetryQueue.ts";
import { finishSafeReturnAwards, processExpiredSessions, publishSafeReturnStarts } from "../../lib/safeReturnScheduler.ts";
import { _markPostgrestBackedForTest } from "../../lib/supabase.ts";
import safeReturn from "../../routes/safeReturn.ts";
import { gatewayClient } from "./roamLocalGateway.ts";

export type Point = "start" | "start-event" | "publish" | "miss" | "retry-claim" | "notice" | "acknowledge" | "stamp";
type Message = { stop?: Point; when?: "before" | "after"; release?: Point; ask?: number; run?: "sweep" | "publish" | "push" | "award"; now?: string };

const cfg = JSON.parse(process.argv[2] ?? "null") as { gateway: string; service: string; sink: string } | null;
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d+$/;
if (!process.send || !cfg || !LOOPBACK.test(cfg.gateway) || !LOOPBACK.test(cfg.sink)) throw new Error("safeReturnWorkerProcess runs only under its local suite");
const say = (message: object) => new Promise<void>((done) => process.send!(message, () => done()));

function pointOf(method: string, path: string, body: string): Point | null {
  if (method === "PATCH" && path === "/safe_return_sessions") return body.includes('"status":"active"') ? "start" : body.includes('"status":"missed"') ? "miss" : null;
  if (method === "POST" && path === "/safe_return_events" && body.includes('"session_started"')) return "start-event";
  if (method === "POST" && path === "/rpc/publish_safe_return_starts") return "publish";
  if (method === "PATCH" && path === "/safe_return_pending_alerts") return "retry-claim";
  if (method === "DELETE" && path === "/safe_return_pending_alerts") return "acknowledge";
  if (method === "POST" && path === "/rpc/notification_insert_unless_duplicate") return "notice";
  if (method === "POST" && path === "/user_stamps") return "stamp";
  return null;
}
const stops = new Map<Point, "before" | "after">();
const held = new Map<Point, () => void>();
const wait = async (point: Point) => {
  const released = new Promise<void>((done) => held.set(point, done));
  await say({ at: point });
  await released;
};

const loopback = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.origin !== cfg.gateway) throw new Error("this process may not reach outside the suite");
  const point = pointOf((init?.method ?? "GET").toUpperCase(), url.pathname, typeof init?.body === "string" ? init.body : "");
  const when = point ? stops.get(point) : undefined;
  if (point && when) stops.delete(point);
  if (point && when === "before") await wait(point);
  const answer = await loopback(input, init);
  if (point && when === "after") await wait(point);
  return answer;
}) as typeof fetch;
_setTestFetch(((_provider: unknown, init?: RequestInit) => loopback(`${cfg.sink}/push`, {
  method: "POST", redirect: "error", headers: { "content-type": "application/json" }, body: init?.body as string,
})) as typeof fetch);

// A person's bearer token is their own id.
const client = gatewayClient(cfg.gateway, cfg.service, (token) => token);
_setTestClient(client, true);
_markPostgrestBackedForTest(client);

const run = {
  sweep: () => processExpiredSessions(client),
  publish: () => publishSafeReturnStarts(client),
  award: () => finishSafeReturnAwards(client),
  push: async (now?: string) => { _setTestNow(now ? () => now : null); try { await new PushRetryQueue(client).processQueue(); } finally { _setTestNow(null); } },
};
process.on("message", (m: Message) => {
  if (m.stop && m.when) stops.set(m.stop, m.when);
  if (m.release) { held.get(m.release)?.(); held.delete(m.release); }
  if (m.run) void run[m.run](m.now).then((value) => say({ answer: m.ask, value: value ?? null }), (err: unknown) => say({ answer: m.ask, error: String((err as Error)?.stack ?? err) }));
});
process.once("disconnect", () => process.exit(1)); // the suite died without stopping this process

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { log: { error() {}, warn() {}, info() {}, debug() {} } }); next(); });
app.use("/api", safeReturn);
const server = app.listen(0, "127.0.0.1", () => { void say({ ready: (server.address() as AddressInfo).port }); });
