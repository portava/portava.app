/**
 * A capacity cut, the claim of its notices and the push, in one run (A20): the real events router, the real delivery
 * code and the real SQL of 3906, 4359 and 4364 on PostgreSQL (PGlite, in-process). Only the push provider is a double.
 *
 * The six schedules: cut, double cut, late, regained, nothing withdrawn, no token. Each one asserts who still holds an
 * offer, who has the in-app notice and which addresses the push went to.
 *
 * PGlite is one session, so the double cut proves that the second claim finds nothing, not that it waits on the first:
 * the wait is N2 in src/test/db/eventCapacityCutOffers.db.test.ts (real PostgreSQL). Nothing here says that a provider
 * or a phone received a push.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/eventOfferWithdrawalRun.test.ts   (listens on 127.0.0.1)
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestFetch } from "../lib/push.js";
import { logger } from "../lib/logger.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import eventsRouter from "../routes/events.js";
import { makeSqlClient, wrapForJson, lit } from "./db/sqlPostgrestAdapter.js";
import { EVENT_WAITLIST_SCHEMA } from "./helpers/eventWaitlistPgliteSchema.js";

const HOST = "f1111111-1111-4111-8111-111111111101";
const A1   = "f1111111-1111-4111-8111-111111111102"; // Going
const W1   = "f1111111-1111-4111-8111-111111111103"; // first in the queue
const W2   = "f1111111-1111-4111-8111-111111111104"; // behind W1
const EV   = "f2222222-2222-4222-8222-222222222201";
const NAMES: Record<string, string> = { [HOST]: "host", [A1]: "a1", [W1]: "w1", [W2]: "w2" };
const phone = (name: string) => `ExponentPushToken[${name}]`;
const CLAIM = "event_claim_offer_withdrawal_pushes";
const migration = (file: string) => readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8");

let db: { exec(s: string): Promise<unknown>; query(s: string): Promise<{ rows: any[] }>; close(): Promise<void> };
let running = 0;
/** Answers of the claim, in order. `holdClaims`: how many claims must have been asked before any of them runs. */
let claims: any[][] = [];
let holdClaims = 1, claimsAsked = 0;
let sent: Array<{ to: string; type: string }> = [];
let warned: string[] = [];

const run = async (q: string): Promise<any[]> => {
  running++;
  try { return JSON.parse(String((await db.query(wrapForJson(q))).rows[0]?.j ?? "[]")); } finally { running--; }
};
async function until(what: string, holds: () => boolean, ms = 20_000) {
  const t0 = Date.now();
  while (!holds()) {
    if (Date.now() - t0 > ms) throw new Error(`not observed: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const base = makeSqlClient(run);
const client = {
  ...base,
  async rpc(fn: string, args: Record<string, unknown> = {}) {
    running++;
    try {
      if (fn === CLAIM) { claimsAsked++; await until(`${holdClaims} claims at once`, () => claimsAsked >= holdClaims); }
      const named = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ");
      const call = `public.${fn}(${named})`;
      if (fn === CLAIM) {
        const data = await run(`SELECT * FROM ${call}`); // as PostgREST writes it: the queue time keeps its microseconds
        claims.push(data);
        return { data, error: null };
      }
      return { data: (await db.query(`SELECT to_json(${call}) AS r`)).rows[0]?.r ?? null, error: null };
    } catch (e: any) {
      return { data: null, error: { code: String(e?.code ?? ""), message: String(e?.message ?? e) } };
    } finally { running--; }
  },
};

let server: http.Server;
let origin = "";
const origLogger = { warn: logger.warn, error: logger.error, info: logger.info };
before(async () => {
  const { PGlite } = await import(process.env.DISCOVERY_PGLITE_MODULE ?? "@electric-sql/pglite");
  db = new PGlite() as unknown as typeof db;
  await db.exec(EVENT_WAITLIST_SCHEMA);
  for (const file of ["3906_event_waitlist_seat_under_event_lock.sql", "4359_event_capacity_cut_offers.sql", "4364_event_offer_withdrawal_notices.sql"]) await db.exec(migration(file));
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {}, child() { return req.log; } }; next(); });
  app.use(eventsRouter);
  app.use(globalErrorHandler);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  _setTestClient(client, true);
  _setTestServiceClient(client as any);
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  _setTestClient(null, false);
  _setTestServiceClient(null);
  await db.close();
});
beforeEach(() => {
  _resetRateLimit();
  claims = []; claimsAsked = 0; holdClaims = 1; sent = []; warned = [];
  (logger as any).warn = (o: unknown, m?: string) => { warned.push(String(m ?? o)); };
  (logger as any).error = (o: unknown, m?: string) => { warned.push(String(m ?? o)); };
  (logger as any).info = () => {};
  _setTestFetch((async (_u: any, init: any) => {
    const messages = JSON.parse(String(init?.body ?? "[]")) as any[];
    for (const m of messages) sent.push({ to: m.to, type: m.data?.type });
    return new Response(JSON.stringify({ data: messages.map(() => ({ status: "ok", id: "t" })) }), { status: 200, headers: { "content-type": "application/json" } });
  }) as any);
});
afterEach(() => { _setTestFetch(null); Object.assign(logger as any, origLogger); });

/** One Going guest, and a queue of [person, holds a live offer]. Everybody has a phone except `phoneless`. */
async function scene(o: { max: number; queue: Array<[string, boolean]>; phoneless?: string[]; devices?: Array<[string, string]> }) {
  const insert = (table: string, row: Record<string, unknown>) => `INSERT INTO public.${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(lit).join(", ")});`;
  await db.exec([
    ...["notifications", "notification_devices", "events", "feature_flags", "profiles"].map((t) => `DELETE FROM public.${t};`),
    ...Object.entries(NAMES).map(([id, name]) => insert("profiles", { id, handle: name, name, expo_push_token: o.phoneless?.includes(id) ? null : phone(name) })),
    ...(o.devices ?? []).map(([user_id, name]) => insert("notification_devices", { user_id, push_token: phone(name) })),
    ...["events_enabled", "events_waitlist_enabled", "push_notifications_enabled"].map((flag) => insert("feature_flags", { flag, enabled: true })),
    insert("events", { id: EV, host_id: HOST, title: "Rooftop quiz", state: "waitlist", visibility: "public", max_attendees: o.max, waitlist_enabled: true, starts_at: "2099-01-01T00:00:00.000Z" }),
    insert("event_rsvps", { event_id: EV, user_id: A1, status: "going" }),
    ...o.queue.map(([user_id, live], i) => insert("event_waitlist", { event_id: EV, user_id, position: i + 1, offer_expires_at: live ? "2098-01-01T00:00:00.000Z" : null })),
  ].join("\n"));
}
/** Capacity lowered by a direct database write: no route runs, so nothing claims the notice. */
const cutInTheDatabase = (max: number) => db.exec(`UPDATE public.events SET max_attendees = ${max} WHERE id = '${EV}';`);
async function hostSetsCapacity(maxAttendees: number) {
  const r = await fetch(`${origin}/events/${EV}`, { method: "PATCH", headers: { authorization: `Bearer ${HOST}`, "content-type": "application/json" }, body: JSON.stringify({ maxAttendees }) });
  assert.equal(r.status, 200, await r.text());
}
/** The push work starts after the reply and is not awaited: wait for `n` claims, then until no statement has run for a while. */
async function delivered(n: number) {
  await until(`${n} claims answered`, () => claims.length >= n);
  for (let quiet = 0; quiet < 10; quiet = running ? 0 : quiet + 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(claims.length, n);
}
const holders = async () => (await run(`SELECT user_id, offer_expires_at IS NOT NULL AS live FROM public.event_waitlist WHERE event_id = '${EV}' ORDER BY position`)).map((r) => [NAMES[r.user_id], r.live ? "live" : null]);
/** The in-app notices of a withdrawal: whose, and what became of the push. Each must still be unread and open the event. */
async function notices() {
  const rows = await run(`SELECT user_id, metadata->>'push' AS push, read_at, dismissed_at, expires_at, action_url, title FROM public.notifications WHERE event_type = 'event.waitlist_offer_withdrawn' ORDER BY user_id`);
  for (const r of rows) assert.deepEqual([r.read_at, r.dismissed_at, r.expires_at, r.action_url, r.title], [null, null, null, `/event/${EV}`, "Spot no longer available"]);
  return rows.map((r) => [NAMES[r.user_id], r.push]);
}
const pushed = () => sent.filter((m) => m.type === "event_waitlist_offer_withdrawn").map((m) => m.to).sort();
const incomplete = () => warned.filter((w) => /Withdrawal push processing incomplete/.test(w));

describe("a capacity edit, the claim and the push in one run (A20)", () => {
  it("A20 cut — the edit withdraws the last offer: that holder has one notice and one push for each phone", async () => {
    await scene({ max: 3, queue: [[W1, true], [W2, true]], devices: [[W2, "w2"], [W2, "w2-tablet"]] });
    await hostSetsCapacity(2);
    await delivered(1);
    assert.deepEqual(await holders(), [["w1", "live"], ["w2", null]], "both keep their place");
    assert.deepEqual(await notices(), [["w2", "claimed"]]);
    assert.deepEqual(pushed(), [phone("w2"), phone("w2-tablet")].sort());
    assert.deepEqual(incomplete(), []);
  });

  it("A20 double cut — two edits at once, both claims asked before either runs: one notice, one push", async () => {
    await scene({ max: 3, queue: [[W1, true], [W2, true]] });
    holdClaims = 2;
    await Promise.all([hostSetsCapacity(2), hostSetsCapacity(2)]);
    await delivered(2);
    assert.deepEqual(claims.map((c) => c.length).sort(), [0, 1], "one claim got the notice, the other nothing");
    assert.deepEqual(await holders(), [["w1", "live"], ["w2", null]]);
    assert.deepEqual(await notices(), [["w2", "claimed"]]);
    assert.deepEqual(pushed(), [phone("w2")]);
  });

  it("A20 late — capacity lowered in the database: the notice is there at once, the push goes with the next edit", async () => {
    await scene({ max: 3, queue: [[W1, true], [W2, true]] });
    await cutInTheDatabase(2);
    assert.deepEqual(await notices(), [["w2", "pending"]]);
    assert.deepEqual(pushed(), []);
    await hostSetsCapacity(2);
    await delivered(1);
    assert.deepEqual(await holders(), [["w1", "live"], ["w2", null]]);
    assert.deepEqual(await notices(), [["w2", "claimed"]], "still the one notice");
    assert.deepEqual(pushed(), [phone("w2")]);
  });

  it("A20 regained — the edit offers the seat to the same person again: the notice stays, no withdrawal push", async () => {
    await scene({ max: 3, queue: [[W1, true]] });
    await cutInTheDatabase(1);
    assert.deepEqual(await holders(), [["w1", null]]);
    await hostSetsCapacity(2);
    await delivered(1);
    assert.deepEqual(await holders(), [["w1", "live"]]);
    assert.deepEqual(await notices(), [["w1", "superseded"]]);
    assert.deepEqual(pushed(), []);
    assert.deepEqual(sent.map((m) => m.to), [phone("w1")], "the only push is the new offer");
  });

  it("A20 nothing withdrawn — a seat is left for the one offer: no notice, no push", async () => {
    await scene({ max: 3, queue: [[W1, true], [W2, false]] });
    await hostSetsCapacity(2);
    await delivered(1);
    assert.deepEqual(claims, [[]], "the claim ran and found nothing");
    assert.deepEqual(await holders(), [["w1", "live"], ["w2", null]]);
    assert.deepEqual(await notices(), []);
    assert.equal(sent.length, 0);
  });

  it("A20 no token — a holder with no phone keeps the in-app notice and gets no push; a holder with one, in the same cut, is still pushed", async () => {
    await scene({ max: 3, queue: [[W1, true], [W2, true]], phoneless: [W2] });
    await hostSetsCapacity(2);
    await delivered(1);
    assert.deepEqual(claims[0]!.map((c) => [NAMES[c.holder], c.outcome]), [["w2", "claimed"]]);
    assert.deepEqual(await holders(), [["w1", "live"], ["w2", null]]);
    assert.deepEqual(await notices(), [["w2", "claimed"]]);
    assert.equal(sent.length, 0);
    assert.deepEqual(incomplete(), [], "having no phone is not a failure");

    claims = []; claimsAsked = 0;
    await scene({ max: 3, queue: [[W1, true], [W2, true]], phoneless: [W2] });
    await hostSetsCapacity(1);
    await delivered(1);
    assert.deepEqual(await holders(), [["w1", null], ["w2", null]]);
    assert.deepEqual(await notices(), [["w1", "claimed"], ["w2", "claimed"]]);
    assert.deepEqual(sent.map((m) => m.to), [phone("w1")]);
    assert.deepEqual(incomplete(), []);
  });
});
