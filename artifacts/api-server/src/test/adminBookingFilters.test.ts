/**
 * The administrator's list of Buddy bookings: a filter is one of the words that the
 * database has, and a list that could not be read is not an empty list.
 *
 * `status` and `payment_mode` are enums. PostgreSQL refuses a word that they do not have
 * (22P02), and the fake table below does the same. The page offered "cash/online", which
 * are no such words, and the refusal was shown as "No bookings found".
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { buildCanonicalVocabulary } from "../scripts/lib/canonicalVocabulary.js";
import { BASELINE, MIGRATION_DIRS } from "../scripts/checkEnumLiterals.js";
import { BOOKING_STATUSES, PAYMENT_MODES } from "../lib/rentBuddyBookingStatus.js";
import rentABuddyRouter from "../routes/rentABuddy.js";

const ADMIN = "aaaaaaaa-1111-4111-8111-000000000001";
type Row = Record<string, any>;
const vocabulary = buildCanonicalVocabulary(BASELINE, MIGRATION_DIRS).values;
const words = (column: string) => [...vocabulary.get(`rent_buddy_bookings.${column}`)!].sort();
let tables: Record<string, Row[]> = {};
let lost = false;
let asked: string[] = [];

function from(table: string) {
  const tests: Array<(r: Row) => boolean> = [];
  let refused: { code: string; message: string } | null = null;
  const run = () => {
    if (table === "rent_buddy_bookings" && lost) refused = { code: "57014", message: "canceling statement due to statement timeout" };
    const rows = (tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
    return refused ? { data: null, error: refused, count: null } : { data: structuredClone(rows), error: null, count: rows.length };
  };
  const one = async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; };
  const b: any = {
    select: () => b, order: () => b, limit: () => b, range: () => b, or: () => b, is: () => b, ilike: () => b, gt: () => b,
    gte: () => b, lte: () => b, neq: () => b,
    eq: (c: string, v: unknown) => {
      if (table === "rent_buddy_bookings" && (c === "status" || c === "payment_mode")) {
        asked.push(`${c}=${v}`);
        if (!words(c).includes(String(v))) refused = { code: "22P02", message: `invalid input value for enum: "${v}"` };
      }
      tests.push((r) => r[c] === v);
      return b;
    },
    in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return b; },
    maybeSingle: one, single: one,
    then: (ok: any, bad: any) => Promise.resolve(run()).then(ok, bad),
  };
  return b;
}

let server: http.Server;
let base = "";
before(async () => {
  const client: any = {
    auth: { getUser: async () => ({ data: { user: { id: ADMIN } }, error: null }) },
    from, rpc: async () => ({ data: null, error: null }),
  };
  _setTestClient(client, true);
  _setTestServiceClient(client);
  const app = express();
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use("/", rentABuddyRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  lost = false;
  asked = [];
  const booking = (id: string, more: Row) => ({ id, traveler_id: "t", buddy_id: "b", city: "Lisbon", category: "city_tour", status: "requested", payment_mode: "full_in_app", ...more });
  tables = {
    profiles: [{ id: ADMIN, account_status: "active", role: "admin" }],
    rent_buddy_profiles: [],
    rent_buddy_bookings: [booking("in-app", {}), booking("with-cash", { payment_mode: "deposit_plus_cash", status: "disputed" })],
  };
});

async function list(query: string) {
  const r = await fetch(`${base}/rent-a-buddy/admin/bookings${query}`, { headers: { authorization: "Bearer fake.jwt.token" } });
  return { status: r.status, body: (await r.json()) as any };
}
const ids = (answer: { body: any }) => answer.body.bookings?.map((b: Row) => b.id);

describe("the administrator's booking filters", () => {
  it("know every word of the two columns, and no other", () => {
    assert.deepEqual([...BOOKING_STATUSES].sort(), words("status"));
    assert.deepEqual([...PAYMENT_MODES].sort(), words("payment_mode"));
  });

  it("find the bookings by the words that the database has", async () => {
    assert.deepEqual(ids(await list("")), ["in-app", "with-cash"]);
    assert.deepEqual(ids(await list("?paymentMode=deposit_plus_cash")), ["with-cash"]);
    assert.deepEqual(ids(await list("?status=requested&paymentMode=full_in_app")), ["in-app"]);
  });

  for (const query of ["?paymentMode=cash", "?paymentMode=online", "?status=open", "?status=requested&status=disputed"]) {
    it(`refuse ${query} and ask the database nothing`, async () => {
      const answer = await list(query);
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.equal(answer.body.bookings, undefined);
      assert.deepEqual(asked, []);
    });
  }

  it("a list that could not be read is an error, not an empty list", async () => {
    lost = true;
    const answer = await list("");
    assert.equal(answer.status, 500, JSON.stringify(answer.body));
    assert.equal(answer.body.bookings, undefined);
  });
});
