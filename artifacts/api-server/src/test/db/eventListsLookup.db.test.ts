/**
 * The lists of events by city and by place, with and without the two indexes of 4423_event_lists_lookup.sql.
 *
 * The real routes run through the real supabase client against a clone of the harness database that holds many events,
 * most of them over and a fifth of them in one city. Every query they send for events is kept. Of each one is checked
 * what it reads and what it answers: without the indexes, with them, after the rollback and after a second apply. It is
 * planned in both ways PostgREST's queries are: with the values, and, as after five calls, without knowing them.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, useDatabase } from "./localDb.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";
import { _clearTestClient, _setTestClient } from "../../lib/http.ts";
import eventsRouter from "../../routes/events.ts";
import { loadNearbyEvents } from "../../routes/mapSearch.ts";

const CLONE = `event_lists_${process.pid}`, ME = randomUUID(), TRIP = randomUUID();
const EVENTS = 40_000, NOT_OVER = "events_not_over_idx", CITY = "events_city_trgm_idx";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const APPLY = file("../../migrations/4423_event_lists_lookup.sql"), UNDO = file("../../../../../db/rollback/2026-12-25-4423-event-lists-lookup-rollback.sql");
const urlFor = (db: string) => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);

/** One host; Lisbon has a fifth of all events. Every twentieth is still to come. Some have no end, no date or no place. */
const SEED = `
SET session_replication_role = replica;
INSERT INTO public.events (id, host_id, title, description, city, country, location_lat, location_lng, starts_at, ends_at, state, visibility)
SELECT md5('e' || n)::uuid, '${ME}', 'Event ' || n, repeat('What we do. ', 30), city, 'PT',
  CASE WHEN n % 23 = 0 THEN NULL ELSE lat + (n % 97 - 48) / 400.0 END, CASE WHEN n % 23 = 0 OR n % 41 = 0 THEN NULL ELSE lng + (n % 89 - 44) / 400.0 END,
  at, CASE WHEN n % 3 > 0 THEN at + interval '3 hours' END,
  (CASE WHEN n % 19 = 0 THEN 'cancelled' WHEN n % 17 = 0 THEN 'draft' ELSE 'open' END)::public.event_state,
  (CASE WHEN n % 13 = 0 THEN 'invite_only' ELSE 'public' END)::public.event_visibility
FROM (SELECT n, CASE WHEN n % 5 = 0 THEN 'Lisbon' ELSE 'Town ' || md5((n % 200)::text) END city,
    CASE WHEN n % 5 = 0 THEN 38.72 ELSE (n % 200) * 0.6 - 60 END lat, CASE WHEN n % 5 = 0 THEN -9.14 ELSE (n % 200) * 1.7 - 170 END lng,
    CASE WHEN n % 211 = 0 THEN NULL WHEN hashint4(n) % 20 = 0 THEN now() + interval '1 minute' * (n % 60000 + 30) ELSE now() - interval '1 minute' * (n * 37 % 1500000 + 1200) END at
  FROM generate_series(1, ${EVENTS}) n) e;
-- What a rewritten filter could lose: no known last day, and one that began long ago and goes on.
INSERT INTO public.events (host_id, title, city, location_lat, location_lng, starts_at, ends_at, state) VALUES
  ('${ME}', 'Always open', 'Lisbon', 38.72, -9.14, now() - interval '9 years', 'infinity', 'open'), ('${ME}', 'Exhibition', 'Lisbon', 38.72, -9.14, now() - interval '1 year', now() + interval '1 year', 'open');
RESET session_replication_role;
INSERT INTO public.trips (id, owner_id, title, destination_city) VALUES ('${TRIP}', '${ME}', 'Trip', 'Lisbon');
INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${TRIP}', '${ME}', 'owner', 'accepted') ON CONFLICT DO NOTHING;`;

const COMING = "(ends_at > now() OR (ends_at IS NULL AND (starts_at IS NULL OR starts_at > now() - interval '12 hours')))";
const SHOWN = "state NOT IN ('draft','cancelled','archived') AND visibility IN ('public','friends_only')";
const BOX = (km: number) => `location_lat BETWEEN 38.72 - ${km}/111.0 AND 38.72 + ${km}/111.0 AND location_lng BETWEEN -9.14 - ${km}/(111*cos(radians(38.72))) AND -9.14 + ${km}/(111*cos(radians(38.72)))`;

interface Plan { "Node Type": string; "Index Name"?: string; "Relation Name"?: string; "Actual Rows": number; "Actual Loops": number; "Rows Removed by Filter"?: number; "Rows Removed by Index Recheck"?: number; Plans?: Plan[] }
interface Read { indexes: string[]; events: number }

describe("lists of events by city and by place", { skip: !HAVE_DB, timeout: 300_000 }, () => {
  let pool: pg.Pool, server: ReturnType<ReturnType<typeof express>["listen"]>, client: any, coming = 0;
  let kept: string[] = [];
  const admin = (sql: string) => { useDatabase(urlFor("postgres")); try { exec(sql, { timeoutMs: 180_000 }); } finally { useDatabase(urlFor(CLONE)); } };

  /** Each list, its indexes, and the same question asked plainly. */
  const LISTS: Array<{ name: string; ask: () => Promise<any>; uses: string[]; plain: string }> = [
    { name: "events in a city", ask: () => get("/events/city/Lisbon"), uses: [CITY, NOT_OVER], plain: `city ILIKE '%Lisbon%'` },
    { name: "the feed of a city", ask: () => get("/events?city=Lisbon"), uses: [CITY, NOT_OVER], plain: `state = 'open' AND city ILIKE '%Lisbon%'` },
    { name: "the feed", ask: () => get("/events"), uses: [NOT_OVER], plain: "state = 'open'" },
    { name: "events near a trip", ask: () => get(`/events/near-trip/${TRIP}`), uses: [CITY, NOT_OVER], plain: `city ILIKE '%Lisbon%'` },
    { name: "events near me", ask: () => get("/events/nearby?lat=38.72&lng=-9.14&radiusKm=10"), uses: [NOT_OVER, "events_geo_idx"], plain: BOX(10) },
    { name: "the events of the map", ask: () => loadNearbyEvents(client, ME, 38.72, -9.14, 25, new Set()), uses: [NOT_OVER, "events_geo_idx"], plain: BOX(25) },
  ];

  async function get(path: string): Promise<any> {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { headers: { authorization: "Bearer me" } });
    const body: any = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body.events;
  }

  /** The first question for events that a list sends, as SQL, and the ids the list shows. */
  async function sent(list: (typeof LISTS)[number]): Promise<{ sql: string; shown: string[] }> {
    kept = [];
    const events = await list.ask();
    const sql = kept.find((one) => /ORDER BY/.test(one) && /"ends_at" IS NULL/.test(one));
    assert.ok(sql, `${list.name}: no question for what is not over was sent`);
    return { sql, shown: events.map((e: any) => e.id) };
  }

  /** What PostgreSQL reads for it. `blind`: with a plan for any value, as PostgREST's prepared query has after five calls. */
  async function read(sql: string, blind: boolean): Promise<Read> {
    const values: string[] = [], types: string[] = [];
    const type: Record<string, string> = { starts_at: "timestamptz", ends_at: "timestamptz", city: "text", location_lat: "float8", location_lng: "float8" };
    const value = (text: string, of: string) => { values.push(text); types.push(of); return `$${values.length}`; };
    const asked = sql.replace(/(_t0\."(\w+)"(?:::text)? (?:>=|<=|>|<|ILIKE) )('(?:[^']|'')*')/g, (_all, left, column, text) => left + value(text, type[column]!))
      .replace(/ (LIMIT|OFFSET) (\d+)/g, (_all, word, n) => ` ${word} ${value(n, "int8")}`);
    assert.ok(values.length >= 5, "the values were taken out");
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE service_role; SET LOCAL plan_cache_mode = force_${blind ? "generic" : "custom"}_plan; PREPARE one (${types.join(",")}) AS ${asked}`);
      const { rows } = await c.query(`EXPLAIN (ANALYZE, FORMAT JSON) EXECUTE one (${values.join(",")})`);
      const found: Read = { indexes: [], events: 0 };
      const walk = (p: Plan) => {
        if (p["Index Name"] && !found.indexes.includes(p["Index Name"])) found.indexes.push(p["Index Name"]);
        if (p["Relation Name"] === "events") found.events += (p["Actual Rows"] + (p["Rows Removed by Filter"] ?? 0) + (p["Rows Removed by Index Recheck"] ?? 0)) * p["Actual Loops"];
        p.Plans?.forEach(walk);
      };
      walk(rows[0]["QUERY PLAN"][0].Plan);
      return found;
    } finally { await c.query("ROLLBACK; DEALLOCATE ALL"); c.release(); }
  }

  /** Every list, in both plans: does it look up what is not over, and does it answer the plain question? */
  async function look(indexed: boolean): Promise<string[][]> {
    const answers: string[][] = [];
    for (const list of LISTS) {
      const { sql, shown } = await sent(list);
      for (const blind of [false, true]) {
        const { indexes, events } = await read(sql, blind), where = `${list.name}${blind ? ", any value" : ""}: ${indexes.join(" + ") || "every event"}, ${events} events read`;
        if (indexed) {
          for (const name of list.uses) assert.ok(indexes.includes(name), where);
          assert.ok(events <= coming, `nothing that is over is read (${where}; ${coming} are not over)`);
        } else assert.ok(!indexes.includes(NOT_OVER) && !indexes.includes(CITY) && events > coming, where);
      }
      // The whole list, not only its first page: what has no date comes last.
      const rows = JSON.parse(Object.values((await pool.query(sql.replace(/ LIMIT \d+/, ""))).rows[0])[0] as string).map((r: any) => r.id);
      const plain = await pool.query(`SELECT id FROM public.events WHERE ${SHOWN} AND ${COMING} AND ${list.plain} ORDER BY starts_at NULLS LAST, id`);
      assert.ok(rows.length > 200, `${list.name}: more events than any page`);
      assert.deepEqual(rows, plain.rows.map((r) => r.id), `${list.name}: the same events in the same order`);
      assert.ok(shown.length > 0, `${list.name} shows events`);
      answers.push([...shown].sort());
    }
    return answers;
  }

  before(async () => {
    admin(`DROP DATABASE IF EXISTS "${CLONE}";`);
    admin(`CREATE DATABASE "${CLONE}" TEMPLATE "${new URL(LOCAL_DB_URL.replace(/^postgres(ql)?:\/\/\//, "http://local/")).pathname.slice(1)}";`);
    exec(UNDO); // a chain that has them already starts without them
    exec(`INSERT INTO auth.users (id, email) VALUES ('${ME}', '${ME}@local.test'); INSERT INTO public.profiles (id, handle, name) VALUES ('${ME}', 'ev_${ME.slice(0, 8)}', 'Ana') ON CONFLICT (id) DO NOTHING;`);
    exec(SEED, { timeoutMs: 120_000 });
    exec("VACUUM ANALYZE public.events;");
    pool = new pg.Pool({ connectionString: urlFor(CLONE), max: 6 });
    coming = Number((await pool.query(`SELECT count(*) n FROM public.events WHERE ${COMING}`)).rows[0].n);
    assert.ok(coming > 1_000 && coming < EVENTS / 10, `most events are over (${coming} are not)`);
    const engine: BridgeEngine = {
      query: async (sql) => (await pool.query(sql)).rows,
      async request(statements, role, claims) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let out: pg.QueryResult | undefined;
          for (const one of statements) { if (/FROM public\."?events"? _t0/.test(one)) kept.push(one); out = await c.query(one); }
          await c.query("COMMIT");
          const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof v === "string" ? v : JSON.stringify(v ?? null);
        } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
    };
    client = makeBridge(engine, { url: "https://event-lists.invalid", tokens: () => ({ me: ME }) }).client;
    _setTestClient(client, true);
    const app = express();
    app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    app.use("/api", eventsRouter);
    server = app.listen(0, "127.0.0.1");
    await new Promise((done) => server.once("listening", done));
  });
  after(async () => {
    _clearTestClient();
    await new Promise((done) => server ? server.close(done) : done(null));
    await pool?.end();
    admin(`DROP DATABASE IF EXISTS "${CLONE}" WITH (FORCE);`);
  });

  it("read only what is not over, give the same answers without the indexes, and again after a rollback and a second apply", async () => {
    const without = await look(false);
    exec(APPLY);
    exec(APPLY); // a second time changes nothing
    assert.deepEqual(await look(true), without);
    exec(UNDO);
    assert.deepEqual(await look(false), without);
    exec(UNDO);
    exec(APPLY);
    assert.deepEqual(await look(true), without);
  });

  it("takes an index that was built beforehand, refuses another one of that name, and the rollback leaves what is not its own", () => {
    const names = () => exec(`SELECT indexname FROM pg_indexes WHERE tablename = 'events' AND indexname IN ('${NOT_OVER}','${CITY}') ORDER BY 1`);
    exec(UNDO);
    exec(`CREATE INDEX CONCURRENTLY ${NOT_OVER} ON public.events (ends_at, starts_at);`);
    exec(APPLY);
    assert.deepEqual(names(), [CITY, NOT_OVER]);
    exec(UNDO);
    for (const other of ["(ends_at)", "(ends_at DESC, starts_at)", "(ends_at, starts_at) WHERE state = 'open'"]) {
      exec(`CREATE INDEX ${NOT_OVER} ON public.events ${other};`);
      assert.match(psql(APPLY).stderr, /events_not_over_idx is not the index this file builds/, other);
      assert.deepEqual(names(), [NOT_OVER], "nothing is left half done");
      exec(UNDO);
      assert.deepEqual(names(), [NOT_OVER], "somebody else's index stays");
      exec(`DROP INDEX public.${NOT_OVER};`);
    }
  });
});
