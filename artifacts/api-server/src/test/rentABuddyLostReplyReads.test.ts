/**
 * What the app reads when the reply to a booking, or to an open request, was lost. The server has no key that makes a
 * repeat the same one, so the app keeps its button shut until it has read here whether the first one arrived. A read that
 * failed must therefore never look like "you have none". The same for a Buddy's own lists: the Safety Tools look there for
 * the live booking.
 *
 * Run: node --import tsx/esm --test src/test/rentABuddyLostReplyReads.test.ts
 */
import { after, before, beforeEach, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import bookingsRouter from "../routes/rentABuddy.js";
import marketplaceRouter from "../routes/rentABuddyMarketplace.js";

const ME = "lost-reply-traveler", OTHER = "somebody-else", TOKEN = "lost-reply-token";
let broken: string | null, requests: Record<string, unknown>[], isBuddy = false;

/** Applies the filters, so that a route that forgets one is seen. */
function table(name: string) {
  const tests: ((row: Record<string, unknown>) => boolean)[] = [];
  let single = false, order: ((a: Record<string, unknown>, b: Record<string, unknown>) => number) | null = null, most = Infinity;
  const rows = (): Record<string, unknown>[] => {
    if (name === "profiles") return [{ id: ME, account_status: "active", role: "user" }];
    if (name === "feature_flags") return [{ flag: "rent_buddy_enabled", enabled: true }];
    if (name === "rent_buddy_profiles" && isBuddy) return [{ id: "my-profile" }];
    return name === "rent_buddy_requests" ? requests : [];
  };
  const answer = () => {
    if (broken === name) return { data: null, error: { message: "simulated read failure" } };
    let found = rows().filter((row) => tests.every((t) => t(row)));
    if (order) found = [...found].sort(order);
    found = found.slice(0, most);
    return { data: single ? found[0] ?? null : found, error: null };
  };
  const q: any = new Proxy({}, {
    get(_t, key) {
      if (key === "then") return (resolve: (v: unknown) => void) => Promise.resolve(answer()).then(resolve);
      return (column: string, value: unknown) => {
        if (key === "order" && name === "rent_buddy_requests") order = (a, b) => String(a[column]).localeCompare(String(b[column])) * ((value as { ascending?: boolean })?.ascending === false ? -1 : 1);
        if (key === "limit") most = Number(column);
        if (key === "eq" && (name === "rent_buddy_requests" || name === "feature_flags")) tests.push((row) => row[column] === value);
        if (key === "gt" && name === "rent_buddy_requests") tests.push((row) => String(row[column]) > String(value));
        if (key === "maybeSingle" || key === "single") single = true;
        return q;
      };
    },
  });
  return q;
}
const client = {
  auth: { getUser: async (token: string) => token === TOKEN ? { data: { user: { id: ME } }, error: null } : { data: { user: null }, error: { message: "invalid token" } } },
  from: table,
};

let server: http.Server, base = "";
before(async () => {
  _setTestClient(client, true); _setTestServiceClient(client as never);
  const app = express();
  app.use(express.json());
  app.use("/api", bookingsRouter, marketplaceRouter);
  server = http.createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/rent-a-buddy`;
});
after(async () => { _setTestClient(null, true); _setTestServiceClient(null as never); await new Promise((done) => server.close(done)); });
const later = new Date(Date.now() + 3_600_000).toISOString();
beforeEach(() => {
  broken = null; isBuddy = false;
  requests = [
    { id: "mine", traveler_id: ME, status: "open", expires_at: later, city: "Lisbon", category: "city", duration_minutes: 120, group_size: 1 },
    { id: "theirs", traveler_id: OTHER, status: "open", expires_at: later, city: "Lisbon", category: "city" },
    { id: "over", traveler_id: ME, status: "open", expires_at: new Date(Date.now() - 1000).toISOString(), city: "Lisbon", category: "city" },
    { id: "taken", traveler_id: ME, status: "matched", expires_at: later, city: "Lisbon", category: "city" },
  ];
});
const read = (path: string, token = TOKEN) => fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });

it("bookings that cannot be read are an error, not an empty list", async () => {
  const none = await read("/bookings");
  assert.deepEqual([none.status, await none.json()], [200, { bookings: [] }]);
  broken = "rent_buddy_bookings";
  const failed = await read("/bookings");
  assert.equal(failed.status, 500);
  assert.equal("bookings" in (await failed.json() as object), false);
});

it("the traveller's own requests whatever became of them, and nobody else's", async () => {
  const r = await read("/me/sent-requests");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  const { requests: sent } = await r.json() as { requests: { id: string; durationMinutes: number }[] };
  assert.deepEqual(sent.map((x) => x.id), ["mine", "over", "taken"]);
  assert.equal(sent[0]!.durationMinutes, 120);
  const [mine] = requests, minute = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString();
  requests = Array.from({ length: 60 }, (_, n) => ({ ...mine, id: `r${n}`, created_at: minute(n) }));
  const newest = await (await read("/me/sent-requests")).json() as { requests: { id: string }[] };
  assert.deepEqual([newest.requests.length, newest.requests[0]!.id], [50, "r59"], "the one that was just sent is among many others");
  assert.equal((await read("/me/sent-requests", "wrong")).status, 401);
  broken = "rent_buddy_requests";
  assert.equal((await read("/me/sent-requests")).status, 500);
});

for (const path of ["/me/requests", "/dashboard/requests"]) it(`${path}: what a Buddy was asked for, and that it could not be read, are not the same as none`, async () => {
  const none = await read(path);
  assert.deepEqual([none.status, await none.json()], [200, { requests: [] }], "no Buddy profile");
  isBuddy = true;
  const empty = await read(path);
  assert.deepEqual([empty.status, await empty.json()], [200, { requests: [] }], "a Buddy without a booking");
  for (const table of ["rent_buddy_profiles", "rent_buddy_bookings"]) {
    broken = table;
    const failed = await read(path), body = await failed.json() as Record<string, unknown>;
    assert.deepEqual([failed.status, body.error, "requests" in body], [500, "db_error", false], table);
  }
});
