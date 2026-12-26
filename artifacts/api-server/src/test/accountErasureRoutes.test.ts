/**
 * Every route that writes refuses an account whose permanent deletion has started
 * (lib/accountErasureGate.ts), on the routes the server really registers.
 *
 * WHAT IS PROVEN HERE
 *   the whole app   each of them answers 403 `account_deletion_started`, and nothing was
 *                   written before that, also for a route added later
 *   the open list   it names only routes that exist, and such an account gets past the
 *                   gate on each of them
 *   the rest        a route that does not refuse is listed below, and really asks nobody
 *                   who they are
 *
 * A NEW ROUTE FAILS HERE? It writes and does not go through requireUser. If it asks for a
 * sign-in in another way, hand the request to that helper (lib/accountStateGate.ts). If
 * nobody is signed in there, add it below with its reason.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/accountErasureRoutes.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { appRoutes } from "./helpers/appRoutes.js"; // first: it notes where routers are mounted
import app from "../app.js";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { ERASURE_OPEN_ROUTES } from "../lib/accountErasureGate.js";

/** No person is signed in at these, so there is no account that could be the one. */
const NOBODY_SIGNED_IN: ReadonlyArray<readonly [why: string, routes: readonly string[]]> = [
  ["a provider reports something, and proves itself with a signature", [
    "POST /calls/webhook", "POST /media/generation/webhook/:id", "POST /verification/webhook", "POST /payments/webhooks/:endpoint"]],
  ["our own jobs, which prove themselves with a secret", [
    "POST /admin/cleanup/weather-cache", "POST /admin/cleanup/expired-stories", "POST /admin/jobs/story-retention", "POST /internal/deletion-requests/execute-due",
    "POST /internal/notifications", "POST /internal/notifications/send", "POST /internal/notifications/digest", "POST /internal/notifications/expire", "POST /internal/activity-events",
    "POST /internal/buddy-requests/expire", "POST /circle/internal/cleanup-presence", "POST /postcards/sweep-orphans", "POST /stamps/award"]],
  ["another service with a key of its own; the sensing key goes with the account", [
    "POST /layover/events", "POST /route-plans/:planId/trail-quotes", "POST /route-plans/:planId/quotes", "POST /route-plans/:planId/event-menu-fares",
    "POST /v1/sensing/contributions", "POST /v1/sensing/revoke", "POST /v1/sensing/session"]],
  ["nobody is signed in yet, or any more", ["POST /safety-review", "POST /safety-review/status", "POST /auth/lookup-username", "POST /auth/signup", "POST /crash-report", "POST /devices/:id/unregister", "DELETE /media/file/session"]],
  ["it only reads, whoever asks", ["POST /stamps/catalog/batch"]],
  ["it does nothing yet and says so", ["POST /rent-a-buddy/bookings/:bookingId/pay-deposit", "POST /rent-a-buddy/bookings/:bookingId/pay-full", "POST /rent-a-buddy/bookings/:bookingId/reschedule"]],
];

const USER = "11111111-1111-4111-8111-111111111111";
const token = `x.${Buffer.from(JSON.stringify({ sub: USER, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.x`;
const routes = appRoutes(app).filter(({ key }) => !/^(GET|HEAD|OPTIONS) /.test(key)).map(({ key }) => key);
const open = ERASURE_OPEN_ROUTES.map(({ method, path }) => `${method} ${path.replace("/api", "")}`);

// Every switch is on, every row is there, and the person is an administrator: some routes ask that first.
let asked: number, written: string[];
const row: Record<string, unknown> = { id: USER, user_id: USER, role: "admin", account_status: "deactivated", user_account_states: [], status: "executing" };
const client: any = {
  auth: { getUser: async () => { asked += 1; return { data: { user: { id: USER, app_metadata: {} } }, error: null }; } },
  from: (table: string) => { let flag = ""; const q: any = new Proxy({}, { get: (_t, name) => name === "then"
    ? (done: any) => done({ data: [], error: null, count: 0 })
    : name === "maybeSingle" || name === "single"
      ? async () => ({ data: { ...row, enabled: !/disable|stop|kill/.test(flag) }, error: null })
      : (column: string, value: unknown) => { if (["insert", "update", "upsert", "delete"].includes(String(name))) written.push(`${String(name)} ${table}`); if (name === "eq" && column === "flag") flag = String(value); return q; } }); return q; },
  rpc: async (name: string) => { written.push(`rpc ${name}`); return { data: null, error: null }; },
  storage: { from: () => new Proxy({}, { get: (_t, name) => async () => { written.push(`storage ${String(name)}`); return { data: null, error: { message: "synthetic" } }; } }) },
};
let server: Server, base: string;
before(async () => { _setTestClient(client, true); server = app.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r)); base = `http://127.0.0.1:${(server.address() as any).port}`; });
after(async () => { _clearTestClient(); server.closeAllConnections(); await new Promise((r) => server.close(r)); });

/** Where a route looks at what was sent before it asks who sent it. */
const SENT: Readonly<Record<string, object>> = { "POST /place-recaps": { placeDayId: USER } };
async function send(key: string): Promise<{ refused: boolean; status: number; error: unknown; asked: number; written: string[] }> {
  const [method, path] = key.split(" ") as [string, string]; asked = 0; written = [];
  let part = 0; // a different id for each part: one route refuses to join something with itself
  const url = `/api${path}`.replace("claims:action", "claims:propose").replace(/\{[^}]*\}/g, "").replace(/\/:\w+/g, () => `/22222222-2222-4222-8222-22222222222${part++}`);
  const raw = /\/(upload|poster)$/.test(path); // these read the picture before the sign-in
  const reply = await fetch(base + url, { method, body: raw ? "synthetic" : JSON.stringify(SENT[key] ?? {}), signal: AbortSignal.timeout(5000),
    headers: { authorization: `Bearer ${token}`, "content-type": raw ? "image/png" : "application/json", "sec-fetch-site": "same-origin" } });
  const body = await reply.text(); let answer: any; try { answer = JSON.parse(body); } catch { /* no JSON: not this refusal */ }
  return { refused: reply.status === 403 && answer?.reason === "account_deletion_started", status: reply.status, error: answer?.error, asked, written };
}

describe("every route that writes", () => {
  it("the open list and the list above name only routes that exist, and none twice", () => {
    const listed = [...open, ...NOBODY_SIGNED_IN.flatMap(([, keys]) => keys)];
    assert.deepEqual(listed.filter((key) => !routes.includes(key)), []);
    assert.equal(new Set(listed).size, listed.length);
  });

  it("refuses an account that is being deleted, before anything is written", async () => {
    const excused = new Set([...open, ...NOBODY_SIGNED_IN.flatMap(([, keys]) => keys)]), wrong: string[] = []; let refused = 0;
    for (const key of routes.filter((route) => !excused.has(route))) {
      const got = await send(key);
      if (got.refused && got.written.length === 0) refused += 1; else wrong.push(`${key}: ${got.status}, wrote ${got.written.join(", ") || "nothing"}`);
    }
    assert.deepEqual(wrong, []);
    assert.ok(refused > 1000, String(refused));
  });

  // Named once more, because a row that one of these two saves too late would stay for good: it holds the
  // words and the id of the person, and has no foreign key to them (media_generation_jobs, 4025).
  it("asking the AI provider for a picture and taking a draft back are among them", async () => {
    const drafts = ["POST /media/generation", "DELETE /media/generation/:id"];
    for (const key of drafts) { const got = await send(key); assert.deepEqual([routes.includes(key), got.refused, got.written], [true, true, []], key); }
    row.status = "pending"; try { for (const key of drafts) assert.equal((await send(key)).refused, false, `${key}: who only asked goes on`); } finally { row.status = "executing"; }
  });

  it("an open one lets it through, unless what was sent is not the thing that is open there", async () => {
    for (const { method, path, only } of ERASURE_OPEN_ROUTES) {
      const key = `${method} ${path.replace("/api", "")}`, got = await send(key);
      assert.deepEqual([got.refused, got.asked > 0], [only ? !only({}) : false, true], key);
    }
  });

  // A check in front of the trip routes also asks who it is, and has an answer of its own (lib/tripRetainedRecordGuard.ts).
  it("a member who only keeps the record of a trip hears first that the account is being deleted", async () => {
    row.permissions = { access: "retained_record_only" };
    try {
      assert.equal((await send("POST /trips/:tripId/plan/items")).refused, true);
      row.status = "pending"; assert.equal((await send("POST /trips/:tripId/plan/items")).error, "trip_record_read_only", "without a deletion it is the other answer");
    } finally { delete row.permissions; row.status = "executing"; }
  });

  it("where nobody is signed in, nobody is asked who they are", async () => {
    for (const [why, keys] of NOBODY_SIGNED_IN) for (const key of keys) {
      const got = await send(key);
      assert.deepEqual([got.refused, got.asked, got.written], [false, 0, []], `${key}: ${why}`);
    }
  });
});
