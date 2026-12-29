/**
 * Who is in a layover crew, and who may see whom: one decision each, and the same tap again gets the same answer. Over
 * HTTP through the real routes and PostgreSQL, on two structures:
 *
 *   without 4478   a copy of the database this suite is given, with 4478 taken out where it is installed
 *   with 4478      every check, also those that only the database can hold when two requests meet
 *
 * Two requests meet in a fixed way: `during` lets a second one finish at the moment the first is about to send the named
 * statement, after everything it has read. `refusing` lets the database refuse a named statement, as one that takes too
 * long is refused. `together` sends requests side by side, for the locks of 4478. Real: routes, supabase-js, triggers,
 * functions. PostgREST is postgrestSqlBridge. Synthetic people; the copies are dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _clearTestClient, _setTestClient } from "../../lib/http.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar as value, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { seedCuratedAirport } from "./pressedLayoverApp.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = file("../../migrations/4478_layover_crew_decisions.sql");
const ROLLBACK = file("../../../../../db/rollback/2026-12-28-4478-layover-crew-decisions-rollback.sql");
const scalar = (sql: string) => value(sql) ?? "";
const installed = () => scalar("SELECT to_regprocedure('public.layover_crew_join(uuid,uuid,uuid,text)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); return r.stderr; };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", busy = 0, ams = "";
let meeting: { at: RegExp; nth: number; go: () => Promise<unknown> } | null = null, refusal: { at: RegExp; left: number; after?: RegExp } | null = null;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch;

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s)) && (meeting.nth -= 1) === 0) { const { go } = meeting; meeting = null; await go(); }
    if (refusal?.after) { if (statements.some((s) => refusal!.after!.test(s))) refusal.after = undefined; }
    else if (refusal && refusal.left > 0 && statements.some((s) => refusal!.at.test(s))) {
      refusal.left -= 1;
      throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    }
    busy += 1;
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); busy -= 1; }
  },
};

/** Lets `second` happen when `first` is about to send the statement `at`, or the `nth` such one. Returns what each of them got. */
async function during<T>(at: RegExp, first: () => Promise<Answer>, second: () => Promise<T>, nth = 1): Promise<[Answer, T]> {
  let other: Promise<T> | undefined;
  meeting = { at, nth, go: () => (other = second()).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${got(mine)}`);
  return [mine, await other];
}
/** The database refuses the statement `at` while `what` runs: once, or `times` for a look, which supabase-js repeats; or only when `after` was sent. */
async function refusing(at: RegExp, what: () => Promise<Answer>, times = 1, after?: RegExp): Promise<Answer> {
  refusal = { at, left: times, after };
  try { const answer = await what(); assert.ok(refusal.left < times, `nothing was sent that is ${at}: ${got(answer)}`); return answer; } finally { refusal = null; }
}
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

function copyOf(copy: string, withMigration: boolean): void {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration !== installed()) run(withMigration ? MIGRATION : ROLLBACK);
}
function flag(name: string, on: boolean): void {
  exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${name}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on}`);
  _setTestClient(bridge.client, true); // drops what was remembered of the switches
  invalidateFlagsCache();
}
async function open(copy: string, withMigration: boolean): Promise<void> {
  copyOf(copy, withMigration);
  exec(`INSERT INTO airport_profiles(iata_code,name,city,country,country_code,timezone,lat,lng) VALUES('AMS','Schiphol','Amsterdam','Netherlands','NL','Europe/Amsterdam',52.31,4.76) ON CONFLICT DO NOTHING`);
  ams = scalar(`SELECT id FROM airport_profiles WHERE iata_code='AMS'`);
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://layover-crews.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  for (const name of ["airport_mode_enabled", "layover_plans_enabled", "layover_mutual_discovery_enabled", "layover_crew_split_plans_enabled", "layover_crew_location_enabled"]) flag(name, true);
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const routes of [await import("../../routes/airport.js"), await import("../../routes/layoverCrewLocation.js"), await import("../../routes/layoverConstraints.js")]) app.use("/api", routes.default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}
async function close(copy: string): Promise<void> {
  await settled();
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _clearTestClient();
  _setTestServiceClient(null);
  globalThis.fetch = realFetch;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

// ── travellers on a layover ──────────────────────────────────────────────────

const HOUR = 3600_000;
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
const one = (sql: string) => rows<Row>(sql)[0]!;
/** The write that puts somebody into a crew: 4478's function, or a row of its own. */
const JOINS = /"layover_crew_join"|INSERT INTO public\."layover_crew_members"/, CREATES = /"layover_crew_create"|INSERT INTO public\."layover_crews"/;

async function call(who: string, method: string, path: string, body?: unknown): Promise<Answer> {
  _resetRateLimit();
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
function layover(user: string, o: { ago?: number; in?: number; share?: boolean } = {}): string {
  const id = randomUUID(), at = (h: number) => new Date(Date.now() + h * HOUR).toISOString();
  exec(`INSERT INTO layover_sessions(id,user_id,airport_id,arrival_time,departure_time,status,share_city_status,manual_city,manual_iata)
    VALUES('${id}','${user}','${ams}','${at(-(o.ago ?? 1))}','${at(o.in ?? 9)}','active',${o.share ?? false},'Amsterdam','AMS')`);
  return id;
}
function traveller(label: string, o: Parameters<typeof layover>[1] = {}) {
  const id = seedUser(`crew${label}`);
  signedIn[id] = id;
  exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`);
  const on = (sid: string) => {
    const at = `/airport/sessions/${sid}`;
    const consent = (c: string) => `${at}/discovery/${c}`;
    return {
      id, sid, handle: scalar(`SELECT handle FROM profiles WHERE id='${id}'`),
      crew: () => call(id, "GET", `${at}/crew`),
      create: (title = "Canal walk", maxMembers?: number) => call(id, "POST", `${at}/crew`, { title, ...(maxMembers ? { maxMembers } : {}) }),
      join: (crew: string) => call(id, "POST", `${at}/crew/${crew}/join`),
      leave: () => call(id, "POST", `${at}/crew/leave`),
      leaveShown: (crewId: string) => call(id, "POST", `${at}/crew/leave`, { crewId }), // as the app sends it: the crew on the screen
      end: (outcome = "completed") => call(id, "DELETE", at, { outcome }),
      ask: (handle: string) => call(id, "POST", `${at}/discovery/requests`, { handle }),
      withdraw: (handle: string) => call(id, "POST", `${at}/discovery/withdraw`, { handle }),
      sees: () => call(id, "GET", `${at}/discovery`),
      answer: (c: string, what: "accept" | "decline") => call(id, "POST", `${consent(c)}/${what}`),
      stop: (c: string) => call(id, "DELETE", consent(c)),
      share: (enabled: boolean) => call(id, "PATCH", `${at}/share`, { enabled }),
      plan: (back: number) => call(id, "POST", `${at}/crew/plan`, { branches: [{ memberIds: [], includeMe: true, returnBy: new Date(Date.now() + back * HOUR).toISOString() }], rest: { returnBy: new Date(Date.now() + back * HOUR).toISOString() } }),
      withdrawPlan: (body?: Row) => call(id, "DELETE", `${at}/crew/plan`, body),
      withdrawShown: (planId?: string) => call(id, "DELETE", `${at}/crew/plan?planId=${planId}`), // as the app sends it
      post: (path: string, body: Row) => call(id, "POST", at + path, body),
      get: (path: string) => call(id, "GET", at + path),
      del: (path: string) => call(id, "DELETE", at + path),
      next: (more: Parameters<typeof layover>[1] = {}) => on(layover(id, more)),
      events: (type: string) => Number(scalar(`SELECT count(*) FROM layover_events WHERE user_id='${id}' AND event_type='${type}'`)),
      departed: () => exec(`UPDATE layover_sessions SET arrival_time=now()-interval '9 hours',departure_time=now()-interval '30 minutes' WHERE id='${sid}'`),
      /** The flight was only late, and the traveller says when it leaves now. */
      corrected: async () => { const r = await call(id, "PATCH", at, { departureTime: new Date(Date.now() + 5 * HOUR).toISOString() }); assert.equal(r.status, 200, got(r)); },
      shares: async () => { const r = await call(id, "POST", `${at}/crew/location`, { label: "Cafe by the canal", minutes: 120 }); assert.equal(r.status, 200, got(r)); },
      sharedWith: async () => ((await call(id, "GET", `${at}/crew/location`)).body.crewmates ?? []) as Row[],
    };
  };
  return on(layover(id, o));
}
type Traveller = ReturnType<typeof traveller>;
/** Who is in the crew by the rows: the role, and whether they are marked as left. */
const members = (crew: string) => rows<Row>(`SELECT user_id,role,left_at IS NOT NULL AS gone FROM layover_crew_members WHERE crew_id='${crew}' ORDER BY joined_at,role DESC`);
const statusOf = (crew: string) => scalar(`SELECT status FROM layover_crews WHERE id='${crew}'`);
async function founded(owner: Traveller, max?: number): Promise<string> {
  const r = await owner.create("Canal walk", max);
  assert.equal(r.status, 200, got(r));
  return r.body.crew.id as string;
}
/** The crews somebody is in by the rows, whether or not a reader shows them. */
const rowsOf = (who: Traveller) => rows<Row>(`SELECT m.crew_id FROM layover_crew_members m JOIN layover_crews c ON c.id=m.crew_id WHERE m.user_id='${who.id}' AND m.left_at IS NULL AND c.status<>'disbanded'`).map((r) => r.crew_id as string);
async function joined(who: Traveller, crew: string): Promise<Answer> { const r = await who.join(crew); assert.equal(r.status, 200, got(r)); return r; }

// ── the crew ─────────────────────────────────────────────────────────────────

function crews(withMigration: boolean) {
  it("whoever left and joins again is in the crew, on the layover they came from", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    await joined(guest, crew);
    assert.equal((await guest.leave()).status, 200);
    const again = await joined(guest, crew);
    assert.equal(again.body.crew.memberCount, 2, got(again));
    assert.equal((await guest.crew()).body.inCrew, true);
    assert.deepEqual(members(crew).map((m) => m.gone), [false, false]);
    const once = await joined(guest, crew);
    assert.equal(once.body.crew.memberCount, 2);
    assert.equal(guest.events("crew_joined"), 2, "joined twice, and the tap that changed nothing is not told");
  });

  it("a full crew takes nobody who had left it, and a block that came in between is not told", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), third = traveller("third"), crew = await founded(owner, 2);
    await joined(guest, crew); await guest.leave(); await joined(third, crew);
    const full = await guest.join(crew);
    assert.equal(full.status, 400, got(full)); assert.match(full.body.message, /full/);
    await third.leave();
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${owner.id}','${guest.id}')`);
    const blocked = await guest.join(crew), closed = await guest.join(randomUUID());
    assert.deepEqual([blocked.status, blocked.body.message], [closed.status, closed.body.message], "the same words as for a crew that is not there");
    assert.equal(members(crew).filter((m) => !m.gone).length, 1);
  });

  it("the same request again gets the same crew, and another one is refused", async () => {
    const owner = traveller("owner"), first = await owner.create(), again = await owner.create();
    assert.deepEqual([first.status, again.status], [200, 200], got(again));
    assert.equal(again.body.crew.id, first.body.crew.id);
    assert.equal(scalar(`SELECT count(*) FROM layover_crews WHERE created_by='${owner.id}'`), "1");
    assert.equal(owner.events("crew_created"), 1);
    const other = await owner.create("Museum");
    assert.equal(other.status, 400, got(other)); assert.match(other.body.message, /already in a crew/);
  });

  it("leaving twice is leaving once, for a member and for the founder", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    await joined(guest, crew);
    for (const [who, disbanded] of [[guest, false], [owner, true]] as const) {
      const answers = [await who.leave(), await who.leave()];
      for (const a of answers) assert.deepEqual([a.status, a.body], [200, { ok: true, inCrew: false, disbanded }], got(a));
      assert.equal(who.events("crew_left"), 1);
    }
    assert.equal(statusOf(crew), "disbanded");
  });

  it("disbanding that fails can be done again, and one that closed the crew is done", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    await joined(guest, crew);
    const failed = await refusing(/UPDATE public\."layover_crews"/, () => owner.leave());
    assert.equal(failed.status, 500, got(failed));
    assert.equal((await owner.crew()).body.inCrew, true, "nothing has happened yet");
    const again = await owner.leave();
    assert.deepEqual([again.status, again.body.disbanded, statusOf(crew)], [200, true, "disbanded"], got(again));
    const second = traveller("owner"), theirs = await founded(second);
    const done = await refusing(/UPDATE public\."layover_crew_members"/, () => second.leave());
    assert.deepEqual([done.status, done.body.disbanded, statusOf(theirs)], [200, true, "disbanded"], got(done));
    assert.equal((await second.crew()).body.inCrew, false);
  });

  it("ending a layover closes the crew founded with it, and its founder can form another one", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), late = traveller("late"), crew = await founded(owner);
    await joined(guest, crew);
    assert.equal((await owner.end("cancelled")).status, 200);
    assert.equal(statusOf(crew), "disbanded");
    assert.equal((await late.join(crew)).status, 404);
    assert.equal((await guest.crew()).body.inCrew, false);
    const next = owner.next(), here = await next.crew();
    assert.notEqual(here.body.city, null, got(here));
    assert.equal((await next.create()).status, 200);
  });

  it("a crew ends with its founder's layover although nobody marked it: ended elsewhere, or flown away", async () => {
    for (const over of ["ended", "departed"]) {
      const owner = traveller("owner"), guest = traveller("guest"), late = traveller("late"), crew = await founded(owner);
      await joined(guest, crew);
      if (over === "ended") exec(`UPDATE layover_sessions SET status='expired' WHERE id='${owner.sid}'`); else owner.departed();
      assert.equal(statusOf(crew), "open");
      const join = await late.join(crew);
      assert.equal(join.status, 404, `${over}: ${got(join)}`);
      assert.equal((await guest.crew()).body.inCrew, false, over);
      assert.equal((await owner.next().create()).status, 200, over);
      assert.equal((await guest.create("Our own")).status, 200, over);
    }
  });

  it("a member whose layover is over takes no place and does not set the time for the others", async () => {
    for (const over of ["ended by them", "expired", "departed"]) {
      const owner = traveller("owner"), guest = traveller("guest", { in: 6 }), third = traveller("third"), crew = await founded(owner, 2);
      const alone = (await owner.crew()).body.solution.sharedReturnBy;
      await joined(guest, crew);
      const both = (await owner.crew()).body;
      assert.ok(alone && both.solution.sharedReturnBy < alone, "the guest has to be back first");
      if (over === "ended by them") assert.equal((await guest.end()).status, 200);
      else if (over === "expired") exec(`UPDATE layover_sessions SET status='expired' WHERE id='${guest.sid}'`); else guest.departed();
      const left = (await owner.crew()).body;
      assert.deepEqual([left.crew.memberCount, left.solution.sharedReturnBy, left.solution.feasible], [1, alone, true], over);
      const taken = await joined(third, crew);
      assert.equal(taken.body.crew.memberCount, 2, over);
      assert.equal(members(crew).filter((m) => !m.gone).length, 2, `${over}: whoever is gone is marked`);
    }
  });

  it("whose flight has left neither joins nor forms a crew, and is offered none", async () => {
    const owner = traveller("owner"), gone = traveller("gone"), crew = await founded(owner);
    gone.departed();
    const join = await gone.join(crew), create = await gone.create(), look = await gone.crew();
    assert.equal(join.status, 400, got(join)); assert.match(join.body.message, /layover has ended/);
    assert.equal(create.status, 400, got(create)); assert.match(create.body.message, /layover has ended/);
    assert.deepEqual([look.body.inCrew, look.body.reason], [false, "layover_ended"]);
    assert.equal(members(crew).length, 1);
  });

  it("leaving is leaving also while a late flight hides the crew: a corrected time brings nobody back", async () => {
    for (const late of ["the founder's flight", "their own flight"]) {
      const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner), whose = late === "their own flight" ? guest : owner;
      await joined(guest, crew); await guest.shares();
      assert.equal((await owner.sharedWith()).length, 1);
      whose.departed();
      for (let n = 0; n < 2; n += 1) { const r = await guest.leave(); assert.deepEqual([r.status, r.body], [200, { ok: true, inCrew: false, disbanded: false }], `${late}: ${got(r)}`); }
      assert.equal(guest.events("crew_left"), 1, late);
      await whose.corrected();
      assert.equal((await guest.crew()).body.inCrew, false, late);
      assert.deepEqual([(await owner.crew()).body.crew.memberCount, await owner.sharedWith()], [1, []], late);
    }
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    await joined(guest, crew); owner.departed();
    for (let n = 0; n < 2; n += 1) { const r = await owner.leave(); assert.deepEqual([r.status, r.body.disbanded, statusOf(crew)], [200, true, "disbanded"], got(r)); }
    await owner.corrected();
    assert.deepEqual([(await owner.crew()).body.inCrew, (await guest.crew()).body.inCrew], [false, false]);
  });

  it("leaving a hidden crew that fails is not told as done, and can be done again", async () => {
    for (const [role, at] of [["guest", /UPDATE public\."layover_crew_members"/], ["owner", /UPDATE public\."layover_crews"/], ["guest", /\('crew_id', _t0\."crew_id"\) \|\| jsonb_build_object\('role'/]] as const) {
      const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner), who = role === "guest" ? guest : owner;
      await joined(guest, crew); owner.departed();
      const failed = await refusing(at, () => who.leave(), at.source.startsWith("UPDATE") ? 1 : 99);
      assert.ok(failed.status >= 500, got(failed)); assert.deepEqual(rowsOf(who), [crew]);
      assert.equal((await who.leave()).status, 200); assert.deepEqual(rowsOf(who), []);
    }
  });

  it("whoever goes on to another crew has left the one that a late flight hides", async () => {
    for (const how of ["forms", "joins", "joins again"]) {
      const owner = traveller("owner"), other = traveller("other"), guest = traveller("guest"), crew = await founded(owner), theirs = await founded(other);
      if (how === "joins again") { await joined(guest, theirs); await guest.leave(); }
      await joined(guest, crew); await guest.shares(); owner.departed();
      const next = how === "forms" ? await founded(guest) : (await joined(guest, theirs), theirs);
      assert.deepEqual(rowsOf(guest), [next], how);
      await owner.corrected();
      assert.deepEqual([(await owner.crew()).body.crew.memberCount, await owner.sharedWith()], [1, []], how);
      assert.equal((await guest.crew()).body.crew.id, next, how);
      await guest.leave();
      assert.equal((await guest.crew()).body.inCrew, false, how);
    }
  });

  it("a founder who goes on to another crew closes the one that their late flight hides; being refused closes nothing", async () => {
    for (const how of ["forms", "joins"]) {
      const owner = traveller("owner"), other = traveller("other"), guest = traveller("guest"), crew = await founded(owner), theirs = await founded(other, 2);
      await joined(guest, crew); owner.departed();
      const next = owner.next();
      if (how === "joins") {
        const third = traveller("third"); await joined(third, theirs);
        const full = await next.join(theirs);
        assert.equal(full.status, 400, got(full)); assert.match(full.body.message, /full/); assert.equal(statusOf(crew), "open");
        await third.leave(); await joined(next, theirs);
      } else await founded(next);
      assert.equal(statusOf(crew), "disbanded", how);
      await owner.corrected();
      assert.deepEqual([rowsOf(owner).length, (await guest.crew()).body.inCrew], [1, false], how);
    }
  });

  it("a crew is offered while its founder is on their layover, and not after that", async () => {
    await seedCuratedAirport({} as never, { client: bridge.client, seedUser: async (name: string) => ({ id: seedUser(name) }), query: async (sql: string) => rows(sql) } as never, "AMS");
    exec(`INSERT INTO entry_requirements(passport_country,destination_country,status,allowed_stay_days,official_source_url) SELECT 'US','NL','visa_free',30,'https://example.test/official' WHERE NOT EXISTS (SELECT FROM entry_requirements WHERE passport_country='US' AND destination_country='NL')`);
    for (const name of ["passport_entry_intelligence_enabled", "layover_constraints_enabled"]) flag(name, true);
    const looks = traveller("looks");
    exec(`INSERT INTO traveler_passports(user_id,issuing_country,is_primary) VALUES('${looks.id}','US',true)`);
    const answers = await call(looks.id, "PUT", `/airport/sessions/${looks.sid}/constraints`, { baggageMode: "CARRY_ON_ONLY", recheckRequired: false, airportChangeRequired: false });
    assert.equal(answers.status, 200, got(answers));
    for (const over of ["ended", "departed", "a crew member's block"]) {
      const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
      await joined(guest, crew);
      const offered = async () => { const r = await looks.crew(); assert.equal(r.body.reason, undefined, got(r)); return (r.body.crews as Row[]).some((c) => c.id === crew); };
      assert.equal(await offered(), true, "a crew that runs is offered");
      if (over === "ended") exec(`UPDATE layover_sessions SET status='expired' WHERE id='${owner.sid}'`);
      else if (over === "departed") owner.departed();
      else { guest.departed(); exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${guest.id}','${looks.id}')`); }
      assert.equal(await offered(), false, over);
    }
  });

  it("a block with a member whose flight has left still closes the crew, in the words of a closed one", async () => {
    for (const way of ["by them", "by the joiner"]) {
      const owner = traveller("owner"), guest = traveller("guest"), third = traveller("third"), crew = await founded(owner);
      await joined(guest, crew); guest.departed();
      const [from, to] = way === "by them" ? [guest, third] : [third, guest];
      exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${from.id}','${to.id}')`);
      const join = await third.join(crew);
      assert.equal(join.status, 404, `${way}: ${got(join)}`); assert.match(join.body.message, /no longer open/);
      assert.equal(members(crew).length, 2, way);
    }
  });

  it("a traveller's own old layover holds them in no crew: the next one starts free, and may join the same crew", async () => {
    for (const again of [false, true]) {
      const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
      await joined(guest, crew); if (again) await guest.leave();
      guest.departed();
      const next = guest.next(), look = await next.crew();
      assert.notEqual(look.body.reason, "crew_joined_from_another_layover", got(look)); assert.ok(look.body.city, got(look));
      await joined(next, crew);
      assert.equal(scalar(`SELECT session_id FROM layover_crew_members WHERE crew_id='${crew}' AND user_id='${guest.id}'`), next.sid);
      const here = await next.crew();
      assert.deepEqual([here.body.inCrew, here.body.crew?.memberCount], [true, 2], got(here));
    }
  });

  it("a double tap on Join that meets itself is one member, told once", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    const [late, first] = await during(JOINS, () => guest.join(crew), () => guest.join(crew));
    assert.deepEqual([first.status, late.status, late.body.crew?.memberCount], [200, 200, 2], got(late));
    assert.deepEqual([members(crew).length, guest.events("crew_joined")], [2, 1]);
  });

  it("a repeated Join of somebody who is in the crew brings nobody in, and throws out nobody whose flight is only late", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), late = traveller("late"), crew = await founded(owner);
    await joined(guest, crew); await joined(late, crew); await late.shares();
    late.departed();
    await joined(guest, crew);
    assert.deepEqual(members(crew).map((m) => m.gone), [false, false, false]);
    await late.corrected();
    const back = await late.crew();
    assert.deepEqual([back.body.inCrew, back.body.crew?.memberCount, (await owner.sharedWith()).length], [true, 3, 1], got(back));
  });

  it("a second tap on Leave that is still on its way does not undo what the traveller has decided since", async () => {
    const LOOKS = /FROM public\."layover_crew_members"/, MARKS = /UPDATE public\."layover_crew_members"/;
    for (const since of ["forms a crew", "joins another one", "joins the same one again"]) {
      for (const first of ["was done", "is done meanwhile"]) {
        for (const [at, nth] of [[LOOKS, 2], [LOOKS, 3], ...(first === "was done" ? [] : [[MARKS, 1]])] as Array<[RegExp, number]>) {
          const owner = traveller("owner"), other = traveller("other"), guest = traveller("guest"), crew = await founded(owner), theirs = await founded(other);
          const said = `${since}, the first tap ${first}, ${at} ${nth}`;
          await joined(guest, crew);
          if (first === "was done") assert.equal((await guest.leave()).status, 200);
          const [late, now] = await during(at, () => guest.leave(), async () => {
            if (first !== "was done") assert.equal((await guest.leave()).status, 200);
            if (since === "forms a crew") return await founded(guest);
            const next = since === "joins another one" ? theirs : crew;
            await joined(guest, next); return next;
          }, nth);
          assert.deepEqual([late.status, late.body.disbanded], [200, false], `${said}: ${got(late)}`);
          const here = await guest.crew();
          assert.deepEqual([here.body.inCrew, here.body.crew?.id, statusOf(now)], [true, now, "open"], `${said}: ${got(here)}`);
          assert.equal(guest.events("crew_left"), 1, said);
        }
      }
    }
  });

  it("Leave means the crew on the screen: one that was formed or joined since stays, however late the tap arrives", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    await joined(guest, crew); await guest.leaveShown(crew);
    const next = await founded(guest), late = await guest.leaveShown(crew);
    assert.deepEqual([late.status, late.body], [200, { ok: true, inCrew: false, disbanded: false }], got(late));
    assert.deepEqual([rowsOf(guest), statusOf(next), guest.events("crew_left")], [[next], "open", 1]);
    const strange = await guest.leaveShown(await founded(traveller("other"))), nowhere = await guest.leaveShown(randomUUID());
    assert.deepEqual([strange.status, strange.body], [nowhere.status, nowhere.body], "nobody learns from here that a crew is there");
    assert.equal((await guest.leaveShown("not an id")).status, 400);
    assert.deepEqual(rowsOf(guest), [next]);
    for (let n = 0; n < 2; n += 1) { const r = await guest.leaveShown(next); assert.deepEqual([r.status, r.body.disbanded, statusOf(next)], [200, true, "disbanded"], got(r)); }
    await joined(guest, crew); owner.departed();
    assert.equal((await guest.leaveShown(crew)).status, 200, "also one that a late flight hides");
    assert.deepEqual([rowsOf(guest), guest.events("crew_left")], [[], 3]);
  });

  it("two taps on Leave side by side, in a crew that a late flight hides, are told once", async () => {
    for (const role of ["guest", "owner"]) {
      const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner), who = role === "guest" ? guest : owner;
      await joined(guest, crew); owner.departed();
      const both = await during(/UPDATE public\."layover_crew_members"/, () => who.leave(), () => who.leave());
      for (const a of both) assert.deepEqual([a.status, a.body.disbanded], [200, role === "owner"], got(a));
      assert.deepEqual([rowsOf(who), who.events("crew_left")], [[], 1], role);
    }
  });

  it("a crew that was joined or formed, and could then not be read, is recorded once", async () => {
    const LOOKS = /FROM public\."layover_crew_members"/;
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    const cut = await refusing(LOOKS, () => guest.join(crew), 99, JOINS);
    assert.equal(cut.status, 503, got(cut)); assert.equal(members(crew).length, 2);
    await joined(guest, crew);
    assert.equal(guest.events("crew_joined"), 1);
    if (!withMigration) return; // forming a crew reads nothing after it there
    const founder = traveller("founder"), unread = await refusing(LOOKS, () => founder.create(), 99, CREATES);
    assert.equal(unread.status, 503, got(unread));
    const formed = await founded(founder);
    assert.deepEqual(rows<Row>(`SELECT metadata->>'crewId' AS crew,metadata->>'title' AS title FROM layover_events WHERE user_id='${founder.id}' AND event_type='crew_created'`), [{ crew: formed, title: "Canal walk" }]);
  });

  if (!withMigration) return;

  it("the last place goes to one of two", async () => {
    const owner = traveller("owner"), a = traveller("a"), b = traveller("b"), crew = await founded(owner, 2);
    const [late, first] = await during(JOINS, () => a.join(crew), () => b.join(crew));
    assert.equal(first.status, 200, got(first));
    assert.equal(late.status, 400, got(late)); assert.match(late.body.message, /full/);
    assert.equal(members(crew).length, 2);
  });

  it("nobody joins a crew that is just being closed, and nobody is told that they did", async () => {
    const owner = traveller("owner"), a = traveller("a"), crew = await founded(owner);
    const [late, left] = await during(JOINS, () => a.join(crew), () => owner.leave());
    assert.equal(left.status, 200); assert.equal(late.status, 404, got(late));
    assert.equal(members(crew).length, 1); assert.equal(a.events("crew_joined"), 0);
  });

  it("a block that lands while somebody joins wins, in the words of a closed crew", async () => {
    for (const way of ["by the joiner", "by the founder", "by a member"]) {
      const owner = traveller("owner"), mate = traveller("mate"), a = traveller("a"), crew = await founded(owner);
      await joined(mate, crew);
      const [from, to] = way === "by the joiner" ? [a, owner] : [way === "by the founder" ? owner : mate, a];
      const [late] = await during(JOINS, () => a.join(crew), async () => exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${from!.id}','${to!.id}')`));
      assert.equal(late.status, 404, `${way}: ${got(late)}`); assert.match(late.body.message, /no longer open/);
      assert.equal(members(crew).length, 2, way);
    }
  });

  it("a founder whose layover ends while somebody joins closes the crew, and the function itself knows the city", async () => {
    for (const over of ["ended", "departed"]) {
      const owner = traveller("owner"), a = traveller("a"), crew = await founded(owner);
      const [late] = await during(JOINS, () => a.join(crew), async () => (over === "ended" ? exec(`UPDATE layover_sessions SET status='expired' WHERE id='${owner.sid}'`) : owner.departed()));
      assert.equal(late.status, 404, `${over}: ${got(late)}`); assert.equal(members(crew).length, 1, over);
    }
    const a = traveller("a"), crew = await founded(traveller("owner"));
    const ask = (city: string) => scalar(`SELECT layover_crew_join('${a.id}','${a.sid}','${crew}','${city}')->>'result'`);
    assert.deepEqual([ask("paris"), members(crew).length, ask("amsterdam"), members(crew).length], ["city_mismatch", 1, "ok", 2]);
  });

  it("two requests that are open at the same time: the second one waits for the crew and sees what the first one did", async () => {
    /** `first` is written and not yet stored when `second` arrives; it is stored once the database holds `second` back. */
    const meets = async (first: string, second: () => Promise<Answer>): Promise<Answer> => {
      const c = new pg.Client({ connectionString: scalar("SELECT current_database()") && urlOf(scalar("SELECT current_database()")) });
      await c.connect();
      try {
        await c.query("BEGIN"); await c.query(first);
        const mine = (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
        let answered = false;
        const late = second().finally(() => { answered = true; });
        for (let n = 0; n < 200 && !answered; n += 1) {
          if (scalar(`SELECT count(*) FROM pg_stat_activity WHERE ${mine}=ANY(pg_blocking_pids(pid))`) !== "0") break;
          await new Promise((ok) => setTimeout(ok, 10));
        }
        assert.equal(answered, false, "the second request did not wait for the first one");
        await c.query("COMMIT");
        return await late;
      } finally { await c.end(); }
    };
    const joinSql = (who: Traveller, crew: string) => `SELECT layover_crew_join('${who.id}','${who.sid}','${crew}','amsterdam')`;
    const closeSql = (crew: string) => `UPDATE layover_crews SET status='disbanded',updated_at=now() WHERE id='${crew}' AND status<>'disbanded'`;

    const place = await founded(traveller("owner"), 2), a = traveller("a"), b = traveller("b");
    const full = await meets(joinSql(a, place), () => b.join(place));
    assert.equal(full.status, 400, got(full)); assert.match(full.body.message, /full/); assert.equal(members(place).length, 2);

    const closing = await founded(traveller("owner")), late = await meets(closeSql(closing), () => traveller("late").join(closing));
    assert.equal(late.status, 404, got(late)); assert.match(late.body.message, /no longer open/); assert.equal(members(closing).length, 1);

    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    const left = await meets(joinSql(guest, crew), () => owner.leave());
    assert.deepEqual([left.status, statusOf(crew), (await guest.crew()).body.inCrew], [200, "disbanded", false], got(left));

    const twice = traveller("twice"), x = await founded(traveller("x")), y = await founded(traveller("y"));
    const second = await meets(joinSql(twice, x), () => twice.join(y));
    assert.equal(second.status, 400, got(second)); assert.match(second.body.message, /already in another crew/); assert.deepEqual(rowsOf(twice), [x]);
  });

  it("two travellers who each leave a hidden crew behind that the other one is in do not wait for each other for ever", async () => {
    for (let round = 0; round < 8; round += 1) {
      const crew = await founded(traveller("owner")), other = await founded(traveller("other")), a = traveller("a"), b = traveller("b");
      await joined(a, crew); await joined(b, other); a.departed(); b.departed();
      const answers = await Promise.all([a.next().join(other), b.next().join(crew)]);
      assert.deepEqual(answers.map((r) => r.status), [200, 200], answers.map(got).join("\n"));
      assert.deepEqual([rowsOf(a), rowsOf(b)], [[other], [crew]]);
    }
  });

  it("one traveller is in one crew: a double tap, two crews from two devices, and one that is formed meanwhile", async () => {
    const owner = traveller("owner");
    const [again, first] = await during(CREATES, () => owner.create(), () => owner.create());
    assert.deepEqual([first.status, again.status, again.body.crew?.id], [200, 200, first.body.crew.id], got(again));
    assert.equal(scalar(`SELECT count(*) FROM layover_crews WHERE created_by='${owner.id}'`), "1");
    const x = await founded(traveller("x")), y = await founded(traveller("y")), guest = traveller("guest");
    const [second, one] = await during(JOINS, () => guest.join(x), () => guest.join(y));
    assert.equal(one.status, 200); assert.equal(second.status, 400, got(second)); assert.match(second.body.message, /already in another crew/);
    assert.deepEqual([members(x).length, members(y).length], [1, 2]);
    const both = traveller("both"), [form, join] = await during(CREATES, () => both.create(), () => both.join(x));
    assert.equal(join.status, 200); assert.equal(form.status, 400, got(form));
  });

  it("a layover that ends while the request is on its way joins nothing", async () => {
    const owner = traveller("owner"), a = traveller("a"), b = traveller("b"), crew = await founded(owner);
    const [join] = await during(JOINS, () => a.join(crew), () => a.end());
    assert.equal(join.status, 400, got(join)); assert.match(join.body.message, /layover has ended/);
    const [form] = await during(CREATES, () => b.create(), () => b.end());
    assert.equal(form.status, 400, got(form)); assert.match(form.body.message, /layover has ended/);
    assert.equal(members(crew).length, 1); assert.equal(scalar(`SELECT count(*) FROM layover_crews WHERE created_by='${b.id}'`), "0");
  });

  it("side by side: never too many, never two crews, and nobody waits for ever", async () => {
    for (let round = 0; round < 4; round += 1) {
      const owner = traveller("owner"), other = traveller("other"), crew = await founded(owner, 3), second = await founded(other, 3);
      const guests = [1, 2, 3, 4].map(() => traveller("guest"));
      await Promise.all(guests.flatMap((g, i) => (i % 2 ? [g.join(crew), g.join(second)] : [g.join(second), g.join(crew)])));
      for (const c of [crew, second]) assert.ok(members(c).filter((m) => !m.gone).length <= 3);
      for (const g of guests) assert.ok(Number(scalar(`SELECT count(*) FROM layover_crew_members WHERE user_id='${g.id}' AND left_at IS NULL`)) <= 1);
      const tapper = traveller("tapper"), taps = await Promise.all([1, 2, 3].map(() => tapper.create()));
      assert.deepEqual([...new Set(taps.map((t) => t.body.crew?.id))].length, 1, taps.map(got).join("\n"));
    }
  });
}

// ── the split plan ───────────────────────────────────────────────────────────

function plans() {
  const planOf = (a: Answer) => a.body.plan?.id as string | undefined;
  it("withdrawing means the plan on the screen: a newer one by somebody else stays, and is told", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    await joined(guest, crew);
    const mine = await owner.plan(4);
    assert.equal(mine.status, 200, got(mine));
    const theirs = await guest.plan(3);
    assert.equal(theirs.status, 200, got(theirs));
    const late = await owner.withdrawShown(planOf(mine));
    assert.deepEqual([late.status, late.body.withdrawn, planOf(late)], [200, 0, planOf(theirs)], got(late));
    assert.equal(planOf(await guest.get("/crew/plan")), planOf(theirs));
    const now = await owner.withdrawShown(planOf(theirs)), again = await owner.withdrawPlan({ planId: planOf(theirs) });
    assert.deepEqual([now.status, now.body.withdrawn, again.status, again.body.withdrawn, again.body.plan], [200, 1, 200, 0, null], got(again));
    assert.equal((await owner.withdrawPlan({ planId: "not an id" })).status, 400);
  });

  it("a plan that is proposed at the very moment of the withdrawal stays", async () => {
    const owner = traveller("owner"), guest = traveller("guest"), crew = await founded(owner);
    await joined(guest, crew);
    const mine = await owner.plan(4);
    const [late, theirs] = await during(/UPDATE public\."layover_crew_plans"/, () => owner.withdrawPlan({ planId: planOf(mine) }), () => guest.plan(3));
    assert.deepEqual([late.status, late.body.withdrawn, planOf(late)], [200, 0, planOf(theirs)], got(late));
  });

  it("an app that does not say which plan withdraws the live one, as before; with the switch off nothing is withdrawn", async () => {
    const owner = traveller("owner"), crew = await founded(owner);
    const mine = await owner.plan(4);
    assert.equal(mine.status, 200, got(mine));
    flag("layover_crew_split_plans_enabled", false);
    try {
      assert.notEqual((await owner.withdrawPlan({ planId: planOf(mine) })).status, 200);
      assert.equal(scalar(`SELECT status FROM layover_crew_plans WHERE crew_id='${crew}'`), "proposed");
    } finally { flag("layover_crew_split_plans_enabled", true); }
    const r = await owner.withdrawPlan();
    assert.deepEqual([r.status, r.body], [200, { ok: true, withdrawn: 1 }], got(r));
  });
}

// ── mutual discovery, and a stop of the plan ─────────────────────────────────

function discovery() {
  const share = { share: true };
  const asked = async (a: Traveller, b: Traveller) => {
    assert.equal((await a.ask(b.handle)).status, 200);
    return scalar(`SELECT id FROM layover_discovery_consents WHERE requester_user_id='${a.id}' AND target_user_id='${b.id}' ORDER BY requested_at DESC LIMIT 1`);
  };
  const stored = (c: string) => one(`SELECT status,ended_by_user_id AS by FROM layover_discovery_consents WHERE id='${c}'`);
  const seenBy = async (who: Traveller) => (await who.sees()).body.mutual.map((t: Row) => t.id) as string[];
  const pair = async () => {
    const a = traveller("asks", share), b = traveller("asked", share), c = await asked(a, b);
    assert.equal((await b.answer(c, "accept")).status, 200);
    assert.deepEqual([await seenBy(a), await seenBy(b)], [[b.id], [a.id]]);
    return { a, b, c };
  };

  it("whoever turns sharing off on this layover is shown to nobody, and is back when they turn it on", async () => {
    for (const ladder of [false, true]) {
      flag("layover_presence_ladder_enabled", ladder);
      const { a, b } = await pair();
      const presence = async () => (await a.get("/presence")).body.travelers.map((t: Row) => t.id) as string[];
      assert.deepEqual(await presence(), [b.id]);
      assert.equal((await b.share(false)).status, 200);
      assert.deepEqual([await seenBy(a), await presence()], [[], []], `ladder ${ladder}`);
      assert.equal((await b.share(true)).status, 200);
      assert.deepEqual(await seenBy(a), [b.id]);
    }
  });

  it("a request of somebody who has turned sharing off meanwhile is not shown to the one they asked", async () => {
    const a = traveller("asks", share), b = traveller("asked", share); await asked(a, b);
    assert.equal((await b.sees()).body.incoming.length, 1);
    await a.share(false);
    assert.equal((await b.sees()).body.incoming.length, 0);
  });

  it("taking a request back wins over an answer that comes in between, by handle and by id", async () => {
    for (const how of ["handle", "id"]) {
      const a = traveller("asks", share), b = traveller("asked", share), c = await asked(a, b);
      const [back, yes] = await during(/UPDATE public\."layover_discovery_consents"/, () => (how === "handle" ? a.withdraw(b.handle) : a.stop(c)), () => b.answer(c, "accept"));
      assert.deepEqual([yes.status, back.status], [200, 200], `${how}: ${got(back)}`);
      assert.deepEqual(stored(c), { status: "revoked", by: a.id }, how);
      assert.deepEqual([await seenBy(a), await seenBy(b)], [[], []], how);
    }
  });

  it("an answer that comes after the request was taken back is told so", async () => {
    const a = traveller("asks", share), b = traveller("asked", share), c = await asked(a, b);
    const [yes, back] = await during(/UPDATE public\."layover_discovery_consents"/, () => b.answer(c, "accept"), () => a.withdraw(b.handle));
    assert.deepEqual([back.status, yes.status, stored(c).status], [200, 404, "withdrawn"], got(yes));
  });

  it("the same answer again is the same answer; another one does not change it", async () => {
    const yes = await pair();
    const again = await yes.b.answer(yes.c, "accept");
    assert.deepEqual([again.status, again.body.status], [200, "accepted"], got(again));
    assert.equal((await yes.b.answer(yes.c, "decline")).status, 404);
    assert.equal((await yes.a.answer(yes.c, "accept")).status, 404, "whoever asked does not answer");
    const a = traveller("asks", share), b = traveller("asked", share), c = await asked(a, b);
    for (let n = 0; n < 2; n += 1) { const no = await b.answer(c, "decline"); assert.deepEqual([no.status, no.body.status], [200, "declined"], got(no)); }
    assert.equal((await b.answer(c, "accept")).status, 404);
    assert.equal(stored(c).status, "declined");
  });

  it("a double tap on Accept that meets itself is one acceptance; after a block it is no longer open", async () => {
    const a = traveller("asks", share), b = traveller("asked", share), c = await asked(a, b);
    const [late, first] = await during(/UPDATE public\."layover_discovery_consents"/, () => b.answer(c, "accept"), () => b.answer(c, "accept"));
    assert.deepEqual([first.status, late.status, late.body.status], [200, 200, "accepted"], got(late));
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${a.id}','${b.id}')`);
    const blocked = await b.answer(c, "accept");
    assert.equal(blocked.status, 404, got(blocked)); assert.match(blocked.body.message, /no longer open/);
  });

  it("an acceptance that has run out is not told as one that still holds", async () => {
    const { b, c } = await pair();
    exec(`BEGIN; ALTER TABLE layover_discovery_consents DISABLE TRIGGER USER;
      UPDATE layover_discovery_consents SET requested_at=now()-interval '2 hours',expires_at=now()-interval '1 minute' WHERE id='${c}';
      ALTER TABLE layover_discovery_consents ENABLE TRIGGER USER; COMMIT`);
    const again = await b.answer(c, "accept");
    assert.equal(again.status, 404, got(again)); assert.match(again.body.message, /no longer open/);
  });

  it("'stop seeing each other' twice is once, and whoever did not do it learns nothing new", async () => {
    const { a, b, c } = await pair();
    for (let n = 0; n < 2; n += 1) { const r = await a.stop(c); assert.deepEqual([r.status, r.body.status], [200, "revoked"], got(r)); }
    assert.equal((await b.stop(c)).status, 404);
    assert.deepEqual(stored(c), { status: "revoked", by: a.id });
  });

  it("with the switch off nothing is answered", async () => {
    const { a, b, c } = await pair();
    flag("layover_mutual_discovery_enabled", false);
    try {
      for (const r of [await b.answer(c, "accept"), await a.stop(c), await a.withdraw(b.handle)]) assert.notEqual(r.status, 200, got(r));
      assert.equal((await a.sees()).body.available, false);
      assert.equal(stored(c).status, "accepted");
    } finally { flag("layover_mutual_discovery_enabled", true); }
  });

  it("removing a stop twice is once; a stop of somebody else stays and is not found", async () => {
    const a = traveller("a"), b = traveller("b"), stop = { title: "Coffee", insideAirport: true, durationMin: 30 };
    const added = await a.post("/stops", stop), other = await b.post("/stops", stop);
    const id = added.body.stops?.[0]?.id, theirs = other.body.stops?.[0]?.id;
    assert.ok(id && theirs, got(added));
    for (let n = 0; n < 2; n += 1) { const r = await a.del(`/stops/${id}`); assert.deepEqual([r.status, r.body.stops], [200, []], got(r)); }
    assert.equal(a.events("plan_stop_removed"), 1);
    assert.equal((await refusing(/FROM public\."layover_events"/, () => a.del(`/stops/${id}`), 99)).status, 503, "what cannot be read is not told as removed");
    const notMine = await a.del(`/stops/${theirs}`), nowhere = await a.del(`/stops/${randomUUID()}`);
    assert.equal(notMine.status, 404);
    assert.deepEqual([nowhere.status, nowhere.body], [notMine.status, notMine.body], "nobody learns that a stop of somebody else is there");
    assert.equal((await b.del(`/stops/${id}`)).status, 404, "a stop that somebody else has removed is not told either");
    assert.equal(scalar(`SELECT count(*) FROM layover_plan_stops WHERE id='${theirs}'`), "1");
  });
}

for (const withMigration of [false, true]) {
  const copy = `portava_layover_crews_${process.pid}_${withMigration ? "with" : "without"}`;
  describe(`layover crews and discovery, ${withMigration ? "with" : "without"} 4478`, { skip, concurrency: false }, () => {
    before(() => open(copy, withMigration));
    after(() => close(copy));
    crews(withMigration);
    plans();
    discovery();
  });
}

describe("4478 itself", { skip, concurrency: false }, () => {
  const copy = `portava_layover_crews_${process.pid}_4478`;
  before(() => copyOf(copy, false));
  after(() => { try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); } });

  it("closes the crews without a founder, touches nothing else, runs twice, comes out and goes in again", () => {
    exec(`INSERT INTO airport_profiles(iata_code,name,city,country,country_code,timezone,lat,lng) VALUES('AMS','Schiphol','Amsterdam','Netherlands','NL','Europe/Amsterdam',52.31,4.76) ON CONFLICT DO NOTHING`);
    ams = scalar(`SELECT id FROM airport_profiles WHERE iata_code='AMS'`);
    const make = (how: "live" | "left" | "ended") => {
      const owner = seedUser("crewold"), mate = seedUser("crewold"), sid = layover(owner), msid = layover(mate), crew = randomUUID();
      exec(`INSERT INTO layover_crews(id,city,created_by,created_session_id,title,status,max_members,expires_at) VALUES('${crew}','amsterdam','${owner}','${sid}','Old','open',6,now()+interval '5 hours');
        INSERT INTO layover_crew_members(crew_id,user_id,session_id,role,left_at) VALUES('${crew}','${owner}','${sid}','owner',${how === "left" ? "now()" : "NULL"}),('${crew}','${mate}','${msid}','member',NULL)`);
      if (how === "ended") exec(`UPDATE layover_sessions SET status='completed' WHERE id='${sid}'`);
      return crew;
    };
    const live = make("live"), left = make("left"), ended = make("ended");
    const before = scalar("SELECT md5(string_agg(m::text,'|' ORDER BY m::text)) FROM layover_crew_members m");
    run(MIGRATION);
    assert.deepEqual([statusOf(live), statusOf(left), statusOf(ended)], ["open", "disbanded", "disbanded"]);
    run(MIGRATION);
    run(ROLLBACK);
    assert.equal(installed(), false);
    assert.notEqual(psql(ROLLBACK).status, 0, "nothing is left to take out");
    run(MIGRATION);
    assert.equal(statusOf(live), "open");
    assert.equal(scalar("SELECT md5(string_agg(m::text,'|' ORDER BY m::text)) FROM layover_crew_members m"), before);
  });

  it("notices when a function would stay open to everybody", () => {
    run(ROLLBACK);
    for (const fn of ["public.layover_crew_create(uuid,uuid,text,text,text,text,integer,timestamptz)", "public.layover_crew_join(uuid,uuid,uuid,text)"]) {
      const revoke = MIGRATION.split("\n").find((l) => l.startsWith("REVOKE ALL ON FUNCTION"))!;
      const forgets = MIGRATION.replace(revoke, revoke.replace(fn, "").replace("FUNCTION ,", "FUNCTION ").replace(", FROM", " FROM"));
      assert.notEqual(forgets, MIGRATION);
      const r = psql(forgets);
      assert.notEqual(r.status, 0, fn); assert.match(r.stderr, /only the server may form or join a crew/, fn);
      assert.equal(installed(), false);
    }
    run(MIGRATION);
  });

  it("only the server may call them, and a text it does not know is neither replaced nor taken out", () => {
    for (const fn of ["layover_crew_create(uuid,uuid,text,text,text,text,integer,timestamptz)", "layover_crew_join(uuid,uuid,uuid,text)"]) {
      for (const [role, may] of [["anon", "f"], ["authenticated", "f"], ["service_role", "t"]]) assert.equal(scalar(`SELECT has_function_privilege('${role}','public.${fn}','EXECUTE')`), may, `${role} ${fn}`);
    }
    exec("CREATE OR REPLACE FUNCTION public.layover_crew_join(p_user uuid,p_session uuid,p_crew uuid,p_city text) RETURNS jsonb LANGUAGE sql AS $x$ SELECT '{}'::jsonb $x$");
    for (const sql of [MIGRATION, ROLLBACK]) { const r = psql(sql); assert.notEqual(r.status, 0); assert.match(r.stderr, /4478/); }
    assert.equal(scalar("SELECT prosrc FROM pg_proc WHERE proname='layover_crew_join'").trim(), "SELECT '{}'::jsonb");
  });
});
