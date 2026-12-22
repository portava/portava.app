/**
 * POST /api/hidden-gems — one submission makes one gem, however often it is sent.
 *
 * The real router over a real `hidden_gems` table (PGlite running the table's own
 * migrations), so the PRIMARY KEY decides a race here exactly as it does in
 * production. Only the other tables the route reads are stand-ins.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemSubmitIdempotency.pglite.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";

const ANA = "10000000-0000-4000-8000-000000000001";
const BEN = "10000000-0000-4000-8000-000000000002";
const TRIP = "40000000-0000-4000-8000-000000000001";
const KEY = "5f0c1d7e-1111-4111-8111-00000000abcd";
const GEM = { name: "Lantern Steps", category: "viewpoint", city: "Hoi An", country: "Vietnam", latitude: 15.8801, longitude: 108.338, description: "Quiet at dawn", sourceConfirmation: true, visibility: "public" };

let db: PGlite;
let server: http.Server;
let base: string;
/** Every row written to a table other than hidden_gems. */
let written: Array<{ table: string; row: any }>;
/** Run between a request being accepted and its gem INSERT, to line two up. */
let beforeInsert: (() => Promise<void>) | null;
/** Fail the next gem SELECT, as an unreachable database would. */
let failNextGemRead: boolean;
/** Commit the request, then cut the connection instead of answering. */
let loseNextReply: boolean;
let trip: { id: string; owner_id: string; status: string };

const migration = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/** PostgREST's answers for the few calls this route makes on hidden_gems. */
function gemTable(sql: PGlite) {
  let cols = "*";
  let row: Record<string, unknown> | null = null;
  const where: Array<[string, unknown]> = [];
  async function run(): Promise<{ data: any[] | null; error: any }> {
    try {
      if (row) {
        await beforeInsert?.();
        const keys = Object.keys(row).join(",");
        const { rows } = await sql.query<any>(
          `INSERT INTO hidden_gems(${keys}) SELECT ${keys} FROM jsonb_populate_record(NULL::hidden_gems, $1) RETURNING ${cols}`,
          [row],
        );
        return { data: JSON.parse(JSON.stringify(rows)), error: null }; // timestamps travel as strings
      }
      if (failNextGemRead) { failNextGemRead = false; return { data: null, error: { code: "57P01", message: "connection lost" } }; }
      const { rows } = await sql.query<any>(
        `SELECT ${cols} FROM hidden_gems WHERE ${where.map(([c], i) => `${c}=$${i + 1}`).join(" AND ") || "true"}`,
        where.map(([, v]) => v),
      );
      return { data: JSON.parse(JSON.stringify(rows)), error: null }; // timestamps travel as strings
    } catch (e: any) {
      return { data: null, error: { code: e.code, message: e.message } };
    }
  }
  const builder: any = {
    select(c?: string) { if (c) cols = c; return builder; },
    insert(r: any) { row = r; return builder; },
    eq(c: string, v: unknown) { where.push([c, v]); return builder; },
    async maybeSingle() { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error }; },
    async single() { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error }; },
  };
  return builder;
}

function otherTable(table: string) {
  const rows: Record<string, any[]> = {
    feature_flags: [{ flag: "hidden_gems_enabled", enabled: true }],
    trips: [trip],
  };
  const where: Array<[string, unknown]> = [];
  const list = () => (rows[table] ?? []).filter((r) => where.every(([c, v]) => !(c in r) || r[c] === v));
  const builder: any = {
    insert(row: any) { written.push({ table, row }); return builder; },
    eq(c: string, v: unknown) { where.push([c, v]); return builder; },
    maybeSingle: async () => ({ data: list()[0] ?? null, error: null }),
    single: async () => ({ data: list()[0] ?? null, error: null }),
    then: (ok: any, bad: any) => Promise.resolve({ data: list(), error: null }).then(ok, bad),
  };
  for (const m of ["select", "in", "is", "or", "gt", "lte", "gte", "neq", "not", "order", "limit", "upsert", "update"]) builder[m] = () => builder;
  return builder;
}

const client: any = {
  auth: {
    getUser: async (token: string) => {
      const id = token === "ana" ? ANA : token === "ben" ? BEN : null;
      return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: "invalid token" } };
    },
  },
  from: (table: string) => (table === "hidden_gems" ? gemTable(db) : otherTable(table)),
  rpc: async () => ({ data: null, error: null }),
};

type Sent = { status: number; body: any } | "lost";

function send(body: unknown, opts: { key?: string | string[]; as?: "ana" | "ben" } = {}): Promise<Sent> {
  return new Promise((resolve, reject) => {
    const r = http.request(`${base}/api/hidden-gems`, {
      method: "POST",
      agent: false,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${opts.as ?? "ana"}`,
        ...(opts.key === undefined ? {} : { "Idempotency-Key": opts.key }),
      },
    }, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) }));
    });
    r.on("error", (e: any) => (e.code === "ECONNRESET" ? resolve("lost") : reject(e)));
    r.end(JSON.stringify(body));
  });
}
async function answered(sent: Promise<Sent>) {
  const r = await sent;
  assert.notEqual(r, "lost");
  return r as Exclude<Sent, "lost">;
}
const gems = async () => (await db.query<any>("SELECT * FROM hidden_gems ORDER BY created_at, id")).rows;
const attachments = () => written.filter((w) => w.table === "trip_plan_items");

before(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text); CREATE TABLE places(id uuid PRIMARY KEY);
    CREATE TABLE feature_flags(flag text PRIMARY KEY, enabled boolean, description text);
    INSERT INTO profiles(id) VALUES('${ANA}'),('${BEN}');`);
  await db.exec(migration("../migrations/0043_hidden_gems.sql"));
  await db.exec(migration("../migrations/20260804_hidden_gems_image_url.sql"));
  await db.exec(migration("../../supabase/migrations/20260807_hidden_gems_feed_columns.sql"));
  await db.exec(migration("../migrations/2044_hidden_gems_canonical_place_id.sql"));
  await db.exec(migration("../migrations/2057_hidden_gems_add_a_gem_cols.sql"));

  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    if (!loseNextReply) return next();
    loseNextReply = false;
    res.json = (() => { res.socket!.destroy(); return res; }) as typeof res.json;
    next();
  });
  app.use("/api", hiddenGemsRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  _setTestClient(client, true);
  _setTestServiceClient(client);
});

after(async () => {
  _setTestClient(null, false);
  _setTestServiceClient(null);
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await db.exec("DELETE FROM hidden_gems");
  written = [];
  beforeInsert = null;
  failNextGemRead = false;
  loseNextReply = false;
  trip = { id: TRIP, owner_id: ANA, status: "active" };
});

describe("POST /hidden-gems — a retried submission", () => {
  it("a retry after a lost reply returns the gem that was already created", async () => {
    loseNextReply = true;
    assert.equal(await send(GEM, { key: KEY }), "lost");
    const [saved] = await gems();
    assert.ok(saved, "the first attempt was saved although its reply never arrived");

    const retry = await answered(send(GEM, { key: KEY }));
    assert.equal((await gems()).length, 1, "the retry must not create a second gem");
    assert.equal(retry.status, 200);
    assert.equal(retry.body.ok, true);
    assert.equal(retry.body.replayed, true);
    assert.equal(retry.body.gem.id, saved.id);
    assert.equal(retry.body.gem.name, GEM.name);
  });

  it("two requests that arrive together make one gem, and both are answered with it", async () => {
    // Neither may insert until both have looked and found nothing.
    let waiting = 0;
    let release!: () => void;
    const both = new Promise<void>((r) => { release = r; });
    beforeInsert = () => { if (++waiting === 2) release(); return both; };

    const replies = await Promise.all([answered(send(GEM, { key: KEY })), answered(send(GEM, { key: KEY }))]);
    assert.equal(waiting, 2, "both requests must have reached the insert");
    const rows = await gems();
    assert.equal(rows.length, 1);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 201]);
    assert.deepEqual(replies.map((r) => r.body.gem.id), [rows[0].id, rows[0].id]);
  });

  it("a trip is attached once, and a trip that has since ended does not fail the retry", async () => {
    const body = { ...GEM, tripId: TRIP };
    const first = await answered(send(body, { key: KEY }));
    assert.equal(first.status, 201);
    assert.equal(attachments().length, 1);

    trip.status = "completed";
    const retry = await answered(send(body, { key: KEY }));
    assert.equal(retry.status, 200);
    assert.equal(retry.body.gem.id, first.body.gem.id);
    assert.equal(attachments().length, 1, "the retry must not attach the gem again");
  });

  it("a gem edited after it was saved is still the answer to a late retry", async () => {
    const first = await answered(send(GEM, { key: KEY }));
    await db.query("UPDATE hidden_gems SET name='Lantern Stairs', status='active', updated_at=now() + interval '1 second'");
    const retry = await answered(send(GEM, { key: KEY }));
    assert.equal(retry.status, 200);
    assert.equal(retry.body.gem.id, first.body.gem.id);
    assert.equal(retry.body.gem.name, "Lantern Stairs");
  });

  it("an unreadable database is an error, and the next retry still makes one gem", async () => {
    failNextGemRead = true;
    assert.equal((await answered(send(GEM, { key: KEY }))).status, 500);
    assert.equal((await gems()).length, 0);
    assert.equal((await answered(send(GEM, { key: KEY }))).status, 201);
    assert.equal((await gems()).length, 1);
  });
});

describe("POST /hidden-gems — what a key does not do", () => {
  it("another user sending the same key gets their own gem and sees nothing of the first", async () => {
    const mine = await answered(send({ ...GEM, sensitivityLevel: "protected" }, { key: KEY }));
    const theirs = await answered(send({ ...GEM, name: "Ben's steps", city: "Porto" }, { key: KEY, as: "ben" }));
    assert.equal(theirs.status, 201);
    assert.notEqual(theirs.body.gem.id, mine.body.gem.id);
    assert.equal(theirs.body.gem.name, "Ben's steps");
    assert.deepEqual((await gems()).map((g) => g.submitted_by).sort(), [ANA, BEN]);
  });

  it("a row at this submission's id that belongs to someone else is never returned", async () => {
    const mine = await answered(send(GEM, { key: KEY }));
    await db.query("UPDATE hidden_gems SET submitted_by=$1", [BEN]);
    const again = await answered(send(GEM, { key: KEY }));
    assert.equal(again.status, 500);
    assert.ok(!JSON.stringify(again.body).includes(mine.body.gem.id));
  });

  for (const [what, change] of [
    ["name", { name: "Other steps" }], ["city", { city: "Hue" }], ["pin", { latitude: 16 }],
    ["visibility", { visibility: "private" }], ["crowd level", { crowdLevel: "busy" }],
    ["accessibility", { accessibility: "No stairs" }], ["attestation", { sourceConfirmation: false }],
  ] as const) {
    it(`the same key with a different ${what} is refused, not answered with the old gem`, async () => {
      await answered(send(GEM, { key: KEY }));
      const r = await answered(send({ ...GEM, ...change }, { key: KEY }));
      assert.equal(r.status, 409);
      assert.equal(r.body.error, "conflict");
      assert.equal(r.body.gem, undefined);
      assert.equal((await gems()).length, 1);
    });
  }

  it("checks the dedicated creation fields privately without changing the normal response", async () => {
    const body = { ...GEM, visibility: "circle_only", accessibility: "Ramp", crowdLevel: "quiet" };
    const first = await answered(send(body, { key: KEY }));
    const again = await answered(send(body, { key: KEY }));
    assert.equal(first.status, 201);
    assert.equal(again.status, 200);
    assert.deepEqual(again.body.gem, first.body.gem);
    for (const name of ["visibility", "crowd_level", "accessibility", "source_confirmation"]) {
      assert.equal(name in again.body.gem, false);
    }
  });

  it("a different key is a different gem, even with the same contents", async () => {
    await answered(send(GEM, { key: KEY }));
    assert.equal((await answered(send(GEM, { key: `${KEY}-2` }))).status, 201);
    assert.equal((await gems()).length, 2);
  });

  it("clients that send no key work as before: every request is a new gem", async () => {
    const a = await answered(send(GEM));
    const b = await answered(send(GEM));
    assert.deepEqual([a.status, b.status], [201, 201]);
    assert.equal("replayed" in a.body, false);
    assert.equal((await gems()).length, 2);
  });

  for (const [what, key] of [["too short", "abc"], ["with spaces", "not one key"], ["sent twice", [KEY, `${KEY}-2`]]] as const) {
    it(`a key that is ${what} is refused before anything is saved`, async () => {
      const r = await answered(send(GEM, { key: key as string | string[] }));
      assert.equal(r.status, 400);
      assert.equal(r.body.error, "invalid_payload");
      assert.equal((await gems()).length, 0);
    });
  }
});
