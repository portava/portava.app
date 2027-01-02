/**
 * Memories, highlights and stories: a decision that was made stays made, and the same tap again gets the same answer.
 * Over HTTP through the real routes and PostgreSQL, on two structures:
 *
 *   without 4475   a copy of the database this suite is given, with 4475 taken out where it is installed
 *   with 4475      every check, also those that only the database can hold
 *
 * and, where both ways exist, with the Memory kernel on and off. `during` lets a second request finish at the moment
 * the first one is about to send the named statement, after everything it has read; nothing waits for a clock.
 * Real: routes, supabase-js, triggers, functions. PostgREST is postgrestSqlBridge. Synthetic people; the copies are
 * dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { giveBackTakenDown } from "../../services/appeals/takenDownContent.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = () => file("../../migrations/4475_memory_highlight_story_decisions.sql");
const ROLLBACK = () => file("../../../../../db/rollback/2026-12-28-4475-memory-highlight-story-decisions-rollback.sql");
const installed = () => scalar("SELECT to_regprocedure('public.insert_trip_memory_once(jsonb)') IS NOT NULL") === "t";
const READY = ["memory_item_source_ready", "postcard_canonical_lifecycle_ready", "memory_candidate_origin_ready", "memory_field_edits_ready"];
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0;
let broken: RegExp | null = null, sent: string[] = [];
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    sent.push(...statements);
    if (statements.some((s) => broken?.test(s))) throw new Error("out of reach");
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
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

/** Lets `second` happen when `first` is about to send the statement `at`. Returns what each of them got. */
async function during<T>(at: RegExp, first: () => Promise<Answer>, second: () => Promise<T> | T): Promise<[Answer, T]> {
  let other: Promise<T> | undefined;
  meeting = { at, go: () => (other = Promise.resolve().then(second)).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
}
/**
 * Lets `what` run while another transaction has done `sql` and not finished: it is finished as soon as `waiting` of the
 * server's transactions stand behind it.
 */
async function behind<T>(sql: string, waiting: number, what: () => Promise<T>): Promise<T> {
  const other = await pool.connect();
  try {
    await other.query(`BEGIN; ${sql}`);
    const running = what();
    running.catch(() => {});
    let seen = 0;
    for (const until = Date.now() + 20_000; seen < waiting && Date.now() < until;) {
      seen = Number((await pool.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")).rows[0].n);
    }
    await other.query("COMMIT");
    const out = await running;
    assert.equal(seen, waiting, `not everybody waited: ${JSON.stringify(out)}`);
    return out;
  } finally { other.release(); }
}
/** One read that fails, for as long as `what` takes. */
async function without<T>(read: RegExp, what: () => Promise<T>): Promise<T> {
  const from = sent.length;
  broken = read;
  try { return await what(); } finally { broken = null; assert.ok(sent.slice(from).some((s) => read.test(s)), `nobody asked for ${read}`); }
}
/** What a route still does after its answer (notices, projections) is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(copy: string, withMigration: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration !== installed()) run(withMigration ? MIGRATION() : ROLLBACK());
  exec(["stories_enabled", "memory_merge_split_enabled", "memory_from_own_media_enabled", "memory_import_batches_enabled", "memory_shared_experiences_enabled", "passport_memories_enabled"].map((flag) =>
    `INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;`).join("\n"));
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://decisions.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const name of ["memories", "memoryGraph", "memoryItemVisibility", "memorySharedExperiences", "memoryImportBatches", "stories", "storyArchive", "highlights"]) {
    app.use("/api", (await import(`../../routes/${name}.js`)).default);
  }
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}
async function close(copy: string): Promise<void> {
  await settled();
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  _setTestFetch(null);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

const person = (label: string) => {
  const id = seedUser(label);
  signedIn[id] = id;
  exec(`UPDATE profiles SET date_of_birth='1990-01-01',tag_permission='approval_required' WHERE id='${id}'`);
  return id;
};
async function call(who: string, method: string, path: string, body?: unknown, key: string = randomUUID()): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", "idempotency-key": key },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const got = (a: Answer) => JSON.stringify(a.body);
const count = (sql: string) => Number(scalar(`SELECT count(*) FROM ${sql}`));
const PHOTO = "https://photos.example/p.jpg";

async function switched(flag: string, on: boolean, what: () => Promise<void>): Promise<void> {
  const before = scalar(`SELECT enabled FROM feature_flags WHERE flag='${flag}'`);
  const set = (v: boolean) => { exec(`UPDATE feature_flags SET enabled=${v} WHERE flag='${flag}'`); invalidateFlagsCache(); };
  assert.ok(before, `${flag} is not in the database`);
  try { set(on); await what(); await settled(); } finally { set(before.startsWith("t")); }
}
/** One case with the Memory kernel on, and the same case with it off. */
function both(name: string, what: (on: boolean) => Promise<void>): void {
  for (const on of [true, false]) it(`${name}, ${on ? "with" : "without"} the Memory kernel`, () => switched("memory_kernel_enabled", on, () => what(on)));
}
const kernelOnly = (name: string, what: () => Promise<void>) => it(name, () => switched("memory_kernel_enabled", true, what));

async function memory(owner: string, more: Row = {}): Promise<string> {
  const r = await call(owner, "POST", "/memories", { title: "Rome", state: "published", visibility: "public", ...more });
  assert.equal(r.status, 201, got(r));
  await settled();
  return r.body.memory.id as string;
}
const live = (owner: string) => count(`memories WHERE owner_id='${owner}' AND state<>'deleted'`);

// ── Stories and the highlights made of them ──────────────────────────────────

function story(owner = person("storyowner"), state = "active") {
  const s = randomUUID();
  exec(`INSERT INTO stories(id,owner_id,media_url,media_type,visibility,state) VALUES('${s}','${owner}','${PHOTO}','image/jpeg','public','${state}')`);
  return {
    s, owner, save: () => call(owner, "POST", `/stories/${s}/save-to-highlight`, {}, `story-highlight:${s}`),
    act: (what: string) => call(owner, "POST", `/stories/${s}/${what}`, {}), remove: () => call(owner, "DELETE", `/stories/${s}`),
    stored: () => rows<Row>(`SELECT state,saved_to_highlight_id AS link FROM stories WHERE id='${s}'`)[0]!,
    highlights: () => rows<Row>(`SELECT id FROM highlights WHERE owner_id='${owner}' AND deleted_at IS NULL AND expires_at>now()`).map((h) => h.id as string),
  };
}
const CREATES = (on: boolean) => (on ? /public\."highlight_create_execute"/ : /INSERT INTO public\."highlights"/);

function stories(): void {
  both("a story that was posted again and is saved again gets a highlight that lives", async () => {
    const t = story(), first = await t.save();
    assert.equal(first.status, 201, got(first));
    exec(`UPDATE highlights SET expires_at=now()-interval '1 day',created_at=now()-interval '2 days' WHERE owner_id='${t.owner}'; UPDATE stories SET expires_at=now()-interval '1 day' WHERE id='${t.s}'`);
    assert.equal((await t.act("repost")).status, 200);
    const again = await t.save();
    assert.equal(again.status, 201, got(again));
    assert.deepEqual(t.highlights(), [again.body.highlightId]);
    assert.notEqual(again.body.highlightId, first.body.highlightId);
    assert.deepEqual(t.stored(), { state: "saved", link: again.body.highlightId });
    const repeat = await t.save();
    assert.deepEqual([repeat.status, repeat.body.highlightId, t.highlights().length], [200, again.body.highlightId, 1], got(repeat));
  });
  both("a highlight that its owner deletes no longer holds the story, which can be saved again, as often as wanted", async () => {
    const t = story();
    let before = "";
    for (let round = 0; round < 4; round += 1) {
      const saved = await t.save();
      assert.equal(saved.status, 201, got(saved));
      assert.notEqual(saved.body.highlightId, before);
      before = saved.body.highlightId;
      assert.deepEqual(t.highlights(), [before]);
      assert.equal((await call(t.owner, "DELETE", `/highlights/${before}`)).status, 204);
      assert.deepEqual(t.stored(), { state: "saved", link: null });
    }
  });
  both("a story whose link leads to a highlight that is gone can be saved again", async () => {
    const t = story(), first = await t.save();
    exec(`UPDATE highlights SET deleted_at=now() WHERE id='${first.body.highlightId}'`);
    const again = await t.save();
    assert.equal(again.status, 201, got(again));
    assert.deepEqual(t.highlights(), [again.body.highlightId]);
    assert.equal(t.stored().link, again.body.highlightId);
  });
  both("a highlight that was taken down is not made again from its story", async () => {
    const t = story(), first = await t.save(), id = first.body.highlightId;
    exec(`UPDATE highlights SET deleted_at=now() WHERE id='${id}';
      INSERT INTO moderation_actions(target_user_id,action_type,created_at,metadata) SELECT owner_id,'content_removed',deleted_at,jsonb_build_object('command','REMOVE_REPORTED_CONTENT_V1','target_type','highlight','target_id',id) FROM highlights WHERE id='${id}'`);
    const again = await t.save();
    assert.deepEqual([again.status, again.body.error], [409, "conflict"], got(again));
    assert.deepEqual(t.highlights(), []);
  });
  both("a story is not saved again while nobody can say whether its highlight was taken down", async () => {
    const t = story(), first = await t.save();
    exec(`UPDATE highlights SET deleted_at=now() WHERE id='${first.body.highlightId}'`);
    const r = await without(/public\."moderation_actions"/, t.save);
    assert.equal(r.status, 503, got(r));
    assert.equal(count(`highlights WHERE owner_id='${t.owner}'`), 1);
    assert.equal((await t.save()).status, 201);
  });
  both("a story whose highlight has its file somewhere else by now is still saved", async () => {
    const t = story(), first = await t.save();
    exec(`UPDATE highlights SET media_url='${PHOTO}?moved' WHERE id='${first.body.highlightId}'`);
    const again = await t.save();
    assert.deepEqual([again.status, again.body.highlightId, t.highlights().length], [200, first.body.highlightId, 1], got(again));
    exec(`UPDATE highlights SET deleted_at=now() WHERE id='${first.body.highlightId}'`);
    const next = await t.save();
    assert.deepEqual([next.status, t.highlights(), t.stored().link], [201, [next.body.highlightId], next.body.highlightId], got(next));
  });
  both("a save that is late does not lead the story to a highlight that was made and deleted meanwhile", async (on) => {
    const t = story();
    const [late, made] = await during(CREATES(on), t.save, async () => { const r = await t.save(); assert.equal((await call(t.owner, "DELETE", `/highlights/${r.body.highlightId}`)).status, 204); return r; });
    assert.equal(late.status, 201, got(late));
    assert.notEqual(late.body.highlightId, made.body.highlightId);
    assert.deepEqual([t.highlights(), t.stored().link], [[late.body.highlightId], late.body.highlightId]);
  });
  kernelOnly("another highlight with the same photo, deleted meanwhile, does not make a second one of a story that has one", async () => {
    const t = story(), other = randomUUID();
    exec(`INSERT INTO highlights(id,owner_id,media_url,media_type,expires_at) VALUES('${other}','${t.owner}','${PHOTO}','image/jpeg',now()+interval '1 day')`);
    const first = await t.save();
    assert.equal(first.status, 201, got(first));
    assert.equal((await call(t.owner, "DELETE", `/highlights/${other}`)).status, 204);
    assert.equal((await t.act("repost")).status, 200);
    const again = await t.save();
    assert.deepEqual([Math.floor(again.status / 100), again.body.highlightId, t.highlights(), t.stored().link], [2, first.body.highlightId, [first.body.highlightId], first.body.highlightId], got(again));
  });
  both("a story that was posted again gets a highlight that lives as long as it, also while an earlier one is still shown", async () => {
    const t = story(), first = await t.save(), id = first.body.highlightId;
    exec(`UPDATE highlights SET expires_at=now()+interval '10 minutes',created_at=now()-interval '23 hours 50 minutes' WHERE id='${id}'; UPDATE stories SET expires_at=now()-interval '1 minute' WHERE id='${t.s}';
      UPDATE memory_command_receipts SET created_at=now()-interval '23 hours 50 minutes' WHERE highlight_id='${id}'`);
    assert.equal((await t.act("repost")).status, 200);
    const answers = await Promise.all([t.save(), t.save()]), made = answers[0]!.body.highlightId;
    for (const r of answers) assert.deepEqual([Math.floor(r.status / 100), r.body.highlightId], [2, made], got(r));
    assert.notEqual(made, id);
    assert.deepEqual(t.stored(), { state: "saved", link: made });
    assert.equal(count(`highlights h JOIN stories s ON s.id='${t.s}' WHERE h.id='${made}' AND h.expires_at>=s.expires_at-interval '1 minute'`), 1, "it is not over before the story would be");
    exec(`UPDATE highlights SET expires_at=now()-interval '1 second' WHERE id='${id}'`);
    assert.deepEqual(t.highlights(), [made]);
    const repeat = await t.save();
    assert.deepEqual([repeat.status, repeat.body.highlightId], [200, made], got(repeat));
  });
  kernelOnly("a highlight that outlives the story still stands for it when the story was not marked, or is posted again", async () => {
    for (const lives of ["expires_at=now()+interval '21 hours'", "expires_at=NULL,lifetime_class='PERMANENT'"]) {
      const t = story(), first = await t.save(), id = first.body.highlightId;
      exec(`UPDATE highlights SET ${lives} WHERE id='${id}'; UPDATE memory_command_receipts SET created_at=now()-interval '3 hours' WHERE highlight_id='${id}';
        UPDATE stories SET state='active',saved_to_highlight_id=NULL,expires_at=now()+interval '20 hours' WHERE id='${t.s}'`);
      const again = await t.save();
      assert.deepEqual([Math.floor(again.status / 100), again.body.highlightId, t.stored().link], [2, id, id], got(again));
      assert.equal(count(`highlights WHERE owner_id='${t.owner}'`), 1);
    }
  });
  it("a story that is just being deleted waits for that and becomes no highlight", () => switched("memory_kernel_enabled", true, async () => {
    const t = story();
    const late = await behind(`UPDATE stories SET state='deleted' WHERE id='${t.s}'`, 1, t.save);
    assert.equal(late.status, 404, got(late));
    assert.deepEqual([t.highlights(), t.stored()], [[], { state: "deleted", link: null }]);
    if (installed()) assert.equal(count(`highlights WHERE owner_id='${t.owner}'`), 0, "not even for a moment");
  }));
  for (const [who, state] of [["taken down by a moderator", "removed"], ["deleted by its owner", "deleted"]] as const) {
    both(`a story that is ${who} while it is being saved leaves no highlight`, async (on) => {
      const t = story();
      const [late] = await during(CREATES(on), t.save, () => exec(`UPDATE stories SET state='${state}' WHERE id='${t.s}'`));
      assert.equal(late.status, 404, got(late));
      assert.deepEqual(t.highlights(), []);
      assert.deepEqual(t.stored(), { state, link: null });
    });
    both(`a story that is ${who} just before it is linked leaves no highlight`, async (on) => {
      const t = story();
      let met = false;
      // Where the database makes and links in one step, there is no second statement to meet.
      meeting = { at: /UPDATE public\."stories"/, go: async () => { met = true; exec(`UPDATE stories SET state='${state}' WHERE id='${t.s}'`); } };
      const late = await t.save();
      meeting = null;
      assert.equal(late.status, met ? 404 : 201, got(late));
      assert.equal(met, !(on && installed()));
      if (met) assert.deepEqual([t.highlights(), t.stored()], [[], { state, link: null }]);
    });
  }
  both("a story saved twice at once becomes one highlight, and both taps are told the same", async (on) => {
    const t = story();
    const [a, b] = await during(CREATES(on), t.save, t.save);
    assert.deepEqual(t.highlights(), [b.body.highlightId], got(a));
    assert.deepEqual([Math.floor(a.status / 100), b.status, a.body.highlightId], [2, 201, b.body.highlightId], got(a));
    const u = story();
    const answers = await Promise.all([u.save(), u.save(), u.save()]);
    for (const r of answers) assert.deepEqual([Math.floor(r.status / 100), r.body.highlightId], [2, u.highlights()[0]], got(r));
    assert.equal(u.highlights().length, 1);
    assert.equal(u.stored().link, u.highlights()[0]);
  });
  it("posting again and bringing back, each asked twice, say the same twice", async () => {
    const t = story();
    exec(`UPDATE stories SET state='expired',expires_at=now()-interval '1 day' WHERE id='${t.s}'`);
    const posted = await t.act("repost"), postedAgain = await t.act("repost");
    assert.deepEqual([posted.status, postedAgain.status], [200, 200], got(postedAgain));
    assert.equal(Date.parse(postedAgain.body.expiresAt), Date.parse(posted.body.expiresAt), "the time is not made longer");
    assert.equal(postedAgain.body.story.state, "active");
    assert.equal((await t.remove()).status, 204);
    const back = await t.act("recover"), backAgain = await t.act("recover");
    assert.deepEqual([back.status, backAgain.status, backAgain.body], [200, 200, back.body], got(backAgain));
    const u = story();
    exec(`UPDATE stories SET state='expired',expires_at=now()-interval '1 day' WHERE id='${u.s}'`);
    const [late, first] = await during(/UPDATE public\."stories"/, () => u.act("repost"), () => u.act("repost"));
    assert.deepEqual([late.status, late.body.expiresAt], [200, first.body.expiresAt], got(late));
  });
  it("a story whose time is over is not called posted again, and one that never was deleted is not called brought back", async () => {
    const t = story();
    assert.equal((await t.act("recover")).status, 400);
    exec(`UPDATE stories SET expires_at=now()-interval '1 minute' WHERE id='${t.s}'`);
    assert.equal((await t.act("repost")).status, 400);
    const gone = story(undefined, "removed");
    assert.deepEqual([(await gone.act("repost")).status, (await gone.act("recover")).status], [400, 400]);
    assert.equal((await call(person("other"), "POST", `/stories/${t.s}/repost`, {})).status, 404);
  });
}

// ── Highlights ───────────────────────────────────────────────────────────────

function highlight(owner = person("highlightowner")): { h: string; owner: string } {
  const h = randomUUID();
  exec(`INSERT INTO highlights(id,owner_id,media_url,media_type,expires_at) VALUES('${h}','${owner}','${PHOTO}','image/jpeg',now()+interval '1 day')`);
  return { h, owner };
}
function highlights(): void {
  both("a highlight is pinned and made once when the same tap comes several times at once", async () => {
    const { h, owner } = highlight(), key = randomUUID();
    for (const r of await Promise.all([1, 2, 3, 4].map(() => call(owner, "POST", `/highlights/${h}/pin`, {}, key)))) assert.equal(r.status, 200, got(r));
  });
  kernelOnly("a highlight that is pinned or made by two taps at the very same moment gives both the same answer", async () => {
    const { h, owner } = highlight(), key = randomUUID(), asked = (what: string) => sent.filter((s) => s.includes(`public."${what}"`)).length;
    // Where the functions wait for each other, each of them is asked once. An earlier database undoes one, and it is asked again.
    const times = installed() ? 2 : 3;
    sent = [];
    const pins = await behind(`SELECT 1 FROM highlights WHERE id='${h}' FOR UPDATE`, 2, () => Promise.all([1, 2].map(() => call(owner, "POST", `/highlights/${h}/pin`, {}, key))));
    for (const r of pins) assert.equal(r.status, 200, got(r));
    assert.equal(asked("highlight_kernel_execute"), times);
    const made = await behind(`SELECT 1 FROM profiles WHERE id='${owner}' FOR UPDATE`, 2, () => Promise.all([1, 2].map(() => call(owner, "POST", "/highlights", { mediaUrl: PHOTO, mediaType: "image/jpeg", expiresInHours: 24 }, `${key}-made`))));
    assert.deepEqual(made.map((r) => Math.floor(r.status / 100)), [2, 2], got(made.find((r) => r.status > 299) ?? made[0]!));
    assert.equal(count(`highlights WHERE owner_id='${owner}'`), 2);
    assert.equal(asked("highlight_create_execute"), times);
  });
  both("a highlight deleted twice is deleted, and somebody else is told nothing new", async () => {
    const { h, owner } = highlight();
    assert.deepEqual([(await call(owner, "DELETE", `/highlights/${h}`)).status, (await call(owner, "DELETE", `/highlights/${h}`)).status], [204, 204]);
    assert.equal((await call(person("other"), "DELETE", `/highlights/${h}`)).status, 404);
    assert.equal((await call(owner, "DELETE", `/highlights/${randomUUID()}`)).status, 404);
    const u = highlight();
    const [late] = await during(/UPDATE public\."highlights"/, () => call(u.owner, "DELETE", `/highlights/${u.h}`), async () => { exec(`UPDATE highlights SET deleted_at='2026-01-01T00:00:00Z' WHERE id='${u.h}'`); });
    assert.equal(late.status, 204, got(late));
    assert.equal(count(`highlights WHERE id='${u.h}' AND deleted_at='2026-01-01T00:00:00Z'`), 1, "the time of the first deletion stays");
  });
  both("a highlight that was taken down is not called deleted by its owner, whom an appeal can give it back", async () => {
    const takeDown = (h: string) => `UPDATE highlights SET deleted_at=now() WHERE id='${h}'; INSERT INTO moderation_actions(target_user_id,action_type,created_at,metadata)
      SELECT owner_id,'content_removed',deleted_at,jsonb_build_object('command','REMOVE_REPORTED_CONTENT_V1','target_type','highlight','target_id',id) FROM highlights WHERE id='${h}'`;
    const { h, owner } = highlight(), remove = () => call(owner, "DELETE", `/highlights/${h}`);
    exec(takeDown(h));
    const unread = await without(/public\."moderation_actions"/, remove);
    assert.equal(unread.status, 503, got(unread));
    const r = await remove(), never = await call(owner, "DELETE", `/highlights/${randomUUID()}`);
    assert.deepEqual([r.status, r.body], [404, never.body], got(r));
    const back = await giveBackTakenDown(bridge.client, { id: randomUUID(), appellant_id: owner, target_type: "highlight", target_id: h, resolution_note: null }, "highlight");
    assert.equal(back.action, "highlight_restored", JSON.stringify(back));
    assert.deepEqual([(await remove()).status, (await remove()).status], [204, 204], "now it is the owner who deletes it");
    const u = highlight();
    const [late] = await during(/UPDATE public\."highlights"/, () => call(u.owner, "DELETE", `/highlights/${u.h}`), () => exec(takeDown(u.h)));
    assert.deepEqual([late.status, late.body], [404, never.body], got(late));
  });
  it("a late change of one choice about a highlight leaves the other choices as they are now", async () => {
    const { h, owner } = highlight(), put = (body: Row) => call(owner, "PUT", `/highlights/${h}/projection-policy`, body);
    const stored = () => rows<Row>(`SELECT location_precision,person_visibility,consent_share FROM highlight_projection_policies WHERE highlight_id='${h}'`);
    // The first change of all, twice at once: neither has seen a row.
    const [a, b] = await during(/(INSERT INTO|UPDATE) public\."highlight_projection_policies"/, () => put({ consent: { SHARE: true } }), () => put({ locationPrecision: "EXACT" }));
    assert.deepEqual([a.status, b.status], [200, 200], got(a));
    assert.deepEqual(stored(), [{ location_precision: "EXACT", person_visibility: null, consent_share: true }]);
    const [late] = await during(/(INSERT INTO|UPDATE) public\."highlight_projection_policies"/, () => put({ personVisibility: "NAMED" }), () => put({ consent: { SHARE: false }, locationPrecision: "CITY" }));
    assert.equal(late.status, 200, got(late));
    assert.deepEqual(stored(), [{ location_precision: "CITY", person_visibility: "NAMED", consent_share: false }]);
  });
}

// ── Memories ─────────────────────────────────────────────────────────────────

const WRITES_TAG = (on: boolean) => (on ? /public\."memory_kernel_execute"/ : /UPDATE public\."memory_tags"/);
async function tagged(more: Row = {}) {
  const owner = person("memoryowner"), who = person("memorytagged"), m = await memory(owner, { taggedUserIds: [who], ...more });
  return { owner, who, m, say: (by: string, action: string, key?: string) => call(by, "PATCH", `/memories/${m}/tags/${who}`, { action }, key),
    stored: () => scalar(`SELECT status FROM memory_tags WHERE memory_id='${m}' AND tagged_user_id='${who}'`) };
}

function memories(withMigration: boolean): void {
  if (withMigration) both("somebody taken out of a memory does not come back by an older approval", async (on) => {
    const t = await tagged();
    const [late, removed] = await during(WRITES_TAG(on), () => t.say(t.who, "approve"), () => t.say(t.owner, "remove"));
    assert.deepEqual([removed.status, t.stored()], [200, "removed"], got(removed));
    assert.deepEqual([late.status, late.body.error, late.body.message], [409, "conflict", "This tag was taken out of the memory, so it can't be approved any more."], got(late));
    const u = await tagged();
    const [again, once] = await during(WRITES_TAG(on), () => u.say(u.who, "approve"), () => u.say(u.who, "approve"));
    assert.deepEqual([again.status, once.status, u.stored()], [200, 200, "approved"], got(again));
    assert.deepEqual([(await u.say(u.who, "remove")).status, (await u.say(u.who, "remove")).status, u.stored()], [200, 200, "removed"]);
  });
  if (withMigration) both("an approval that a block overtakes is not found, and the block is not named", async (on) => {
    for (const mine of [true, false]) {
      const t = await tagged(), block = `INSERT INTO blocks(blocker_id,blocked_id) VALUES(${mine ? `'${t.who}','${t.owner}'` : `'${t.owner}','${t.who}'`})`;
      const [late] = await during(WRITES_TAG(on), () => t.say(t.who, "approve"), () => exec(block));
      assert.deepEqual([late.status, late.body.error, late.body.message, t.stored()], [404, "not_found", "Tag not found", "pending"], got(late));
      const u = await tagged();
      const same = await behind(block.replaceAll(t.who, u.who).replaceAll(t.owner, u.owner), 1, () => u.say(u.who, "approve"));
      assert.deepEqual([same.status, same.body.error, same.body.message, u.stored()], [404, "not_found", "Tag not found", "pending"], got(same));
    }
  });
  it("a tag is not approved while nobody can say whether there is a block", () => switched("memory_kernel_enabled", false, async () => {
    const t = await tagged();
    const r = await without(/FROM public\."blocks"/, () => t.say(t.who, "approve"));
    assert.deepEqual([r.status, t.stored()], [503, "pending"], got(r));
    assert.equal((await t.say(t.who, "approve")).status, 200);
  }));
  both("a tag of somebody behind a block is not found, and the block is not named", async () => {
    for (const mine of [true, false]) {
      const t = await tagged();
      exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES(${mine ? `'${t.who}','${t.owner}'` : `'${t.owner}','${t.who}'`})`);
      const r = await t.say(t.who, "approve");
      assert.deepEqual([r.status, r.body.error, r.body.message], [404, "not_found", "Tag not found"], got(r));
      assert.equal(t.stored(), "pending");
      assert.equal((await t.say(t.who, "remove")).status, 200, "taking the own name out always works");
    }
  });
  both("somebody who switched tagging off is told so when they approve a tag", async () => {
    const t = await tagged();
    exec(`UPDATE profiles SET tag_permission='nobody' WHERE id='${t.who}'`);
    const r = await t.say(t.who, "approve");
    assert.deepEqual([r.status, r.body.error], [409, "conflict"], got(r));
    assert.match(r.body.message, /settings/);
    assert.equal(t.stored(), "pending");
  });
  both("a memory, or a photo in it, deleted twice is deleted, and others are told nothing new", async (on) => {
    const owner = person("memoryowner"), other = person("other"), m = await memory(owner), key = randomUUID();
    const photo = (await call(owner, "POST", `/memories/${m}/items`, { mediaUrl: PHOTO, mediaType: "image/jpeg", position: 0 })).body.item.id as string;
    for (const k of [key, key, randomUUID()]) assert.equal((await call(owner, "DELETE", `/memories/${m}/items/${photo}`, undefined, k)).status, 204);
    const m2 = await memory(owner), elsewhere = (await call(owner, "POST", `/memories/${m2}/items`, { mediaUrl: PHOTO, mediaType: "image/jpeg", position: 0 })).body.item.id as string;
    assert.equal((await call(owner, "DELETE", `/memories/${m}/items/${elsewhere}`)).status, 404, "a photo of another memory is still there");
    const theirs = await memory(other), foreign = (await call(other, "POST", `/memories/${theirs}/items`, { mediaUrl: PHOTO, mediaType: "image/jpeg", position: 0 })).body.item.id as string;
    const unknown = [randomUUID(), foreign];
    // With the kernel there is a record of every photo that was taken out. Without it, one that is not in a memory of the owner is
    // taken for gone; in both ways the answer does not tell that somebody else has a photo with this id.
    for (const i of unknown) assert.equal((await call(owner, "DELETE", `/memories/${m}/items/${i}`)).status, on ? 404 : 204);
    assert.equal(count(`memory_items WHERE id='${foreign}'`), 1);
    const mine = randomUUID();
    for (const k of [mine, mine, randomUUID()]) assert.equal((await call(owner, "DELETE", `/memories/${m}`, undefined, k)).status, 204);
    assert.equal((await call(other, "DELETE", `/memories/${m}`)).status, 404);
    assert.equal((await call(owner, "DELETE", `/memories/${randomUUID()}`)).status, 404);
    const [late, first] = await during(/public\."memory_kernel_execute"|UPDATE public\."memories"/, () => call(owner, "DELETE", `/memories/${m2}`), () => call(owner, "DELETE", `/memories/${m2}`));
    assert.deepEqual([late.status, first.status], [204, 204], got(late));
  });
  both("hiding one photo hides that photo only, also when two have the same place in the row", async () => {
    const owner = person("memoryowner"), viewer = person("viewer"), m = await memory(owner), ids: Record<string, string> = {};
    for (const [n, position] of [["a", 0], ["b", 1], ["c", 1]] as const) {
      const r = await call(owner, "POST", `/memories/${m}/items`, { mediaUrl: PHOTO + n, mediaType: "image/jpeg", position });
      assert.equal(r.status, 201, got(r));
      ids[n] = r.body.item.id;
    }
    assert.equal((await call(owner, "PUT", `/memories/${m}/items/${ids["c"]}/visibility`, { visibility: "only_me" })).status, 204);
    const seen = await call(viewer, "GET", `/memories/${m}`);
    assert.deepEqual((seen.body.memory.items ?? seen.body.items).map((i: Row) => i.id).sort(), [ids["a"], ids["b"]].sort(), got(seen));
    assert.equal((await call(owner, "GET", `/memories/${m}`)).body.memory.items.length, 3);
  });
  if (!withMigration) return;

  kernelOnly("a memory that was deleted can be made again, and the same tap still makes one", async () => {
    const owner = person("memoryowner"), key = `mem-${randomUUID()}`, make = () => call(owner, "POST", "/memories", { title: "Sunset", state: "published", visibility: "public" }, key);
    const first = await make(), twice = await make();
    assert.deepEqual([first.status, twice.body.memory.id], [201, first.body.memory.id]);
    assert.equal((await call(owner, "DELETE", `/memories/${first.body.memory.id}`)).status, 204);
    const again = await make(), repeat = await make();
    assert.equal(again.status, 201, got(again));
    assert.notEqual(again.body.memory.id, first.body.memory.id);
    assert.equal(repeat.body.memory.id, again.body.memory.id);
    assert.equal((await call(owner, "GET", `/memories/${again.body.memory.id}`)).status, 200);
    assert.equal(live(owner), 1);
    assert.equal(count(`memory_command_audit WHERE actor_user_id='${owner}' AND command_type='CREATE_MEMORY' AND outcome='accepted'`), 2, "both are in the record");
    exec(`UPDATE memories SET state='removed' WHERE id='${again.body.memory.id}'`);
    await make();
    assert.equal(count(`memories WHERE owner_id='${owner}'`), 2, "one that was taken down is not made again");
  });
  kernelOnly("a memory that was suggested, and one that was merged into another, are not made again by their first tap", async () => {
    const owner = person("memoryowner"), make = (key: string) => call(owner, "POST", "/memories", { title: "Sunset", state: "published", visibility: "public" }, key);
    const suggested = `memory-candidate:${randomUUID()}`, first = await make(suggested);
    assert.equal(first.status, 201, got(first));
    assert.equal((await call(owner, "DELETE", `/memories/${first.body.memory.id}`)).status, 204);
    await make(suggested);
    assert.equal(live(owner), 0, "the suggestion was answered");
    const key = `mem-${randomUUID()}`, gone = (await make(key)).body.memory.id, stays = await memory(owner);
    assert.equal((await call(owner, "POST", "/memories/merge", { survivorId: stays, absorbedIds: [gone] })).status, 200);
    await make(key);
    assert.equal(live(owner), 1, "it lives on in the other one");
  });
  kernelOnly("a memory made from a layover, deleted and made again, is there", async () => {
    const owner = person("memoryowner"), s = randomUUID();
    exec(`INSERT INTO layover_sessions(id,user_id,arrival_time,departure_time,status,manual_city,manual_country) VALUES('${s}','${owner}',now()-interval '9 hours',now()-interval '2 hours','completed','Oslo','Norway')`);
    const make = () => call(owner, "POST", `/memories/from-layover/${s}`, {}, `CREATE_MEMORY_FROM_LAYOVER:${s}`);
    const first = await make();
    assert.equal(first.status, 201, got(first));
    assert.equal((await call(owner, "DELETE", `/memories/${first.body.memory.id}`)).status, 204);
    const again = await make();
    assert.equal(again.status, 201, got(again));
    assert.equal((await call(owner, "GET", `/memories/${again.body.memory.id}`)).status, 200);
    assert.equal(live(owner), 1);
  });
  both("a trip memory made on two devices at once is one memory, and the crew is asked once", async (on) => {
    const owner = person("memoryowner"), crew = person("memorycrew"), t = randomUUID();
    exec(`INSERT INTO trips(id,owner_id,title,start_date,end_date,destination_city,destination_country) VALUES('${t}','${owner}','Rome',current_date-10,current_date-5,'Rome','Italy');
      INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${t}','${crew}','member','accepted') ON CONFLICT DO NOTHING`);
    const make = () => call(owner, "POST", `/trips/${t}/memory`, {});
    const [late, first] = await during(on ? /public\."memory_kernel_execute"/ : /public\."insert_trip_memory_once"/, make, make);
    await settled();
    assert.equal(first.status, 201, got(first));
    assert.deepEqual([late.status, late.body.existing, late.body.memory?.id], [200, true, first.body.memory.id], got(late));
    assert.deepEqual([live(owner), count(`memory_tags WHERE tagged_user_id='${crew}'`), count(`notifications WHERE user_id='${crew}' AND event_type='trip.memory_tagged'`)], [1, 1, 1]);
    assert.equal((await call(owner, "DELETE", `/memories/${first.body.memory.id}`)).status, 204);
    const answers = await Promise.all([make(), make(), make()]);
    for (const r of answers) assert.deepEqual([Math.floor(r.status / 100), r.body.memory?.id], [2, answers.find((x) => x.status === 201)?.body.memory.id], got(r));
    assert.equal(live(owner), 1);
    exec(`UPDATE memories SET state='removed' WHERE owner_id='${owner}' AND state<>'deleted'`);
    assert.equal((await make()).status, 403);
  });
  kernelOnly("two memories with the same photo of a post can be merged; the photo is there once and as private as its strictest copy", async () => {
    const owner = person("memoryowner"), p = randomUUID(), a = await memory(owner), b = await memory(owner);
    exec(`INSERT INTO posts(id,author_id,content,visibility,media_urls) VALUES('${p}','${owner}','x','public',ARRAY['${PHOTO}'])`);
    for (const m of [a, b]) assert.equal(Math.floor((await call(owner, "POST", `/memories/${m}/items/from-post`, { postId: p })).status / 100), 2);
    exec(`UPDATE memory_items SET visibility='only_me',caption='at night' WHERE memory_id='${b}'`);
    const merged = await call(owner, "POST", "/memories/merge", { survivorId: a, absorbedIds: [b] });
    assert.equal(merged.status, 200, got(merged));
    assert.deepEqual(rows(`SELECT memory_id,visibility,caption FROM memory_items WHERE source_post_id='${p}'`), [{ memory_id: a, visibility: "only_me", caption: "at night" }]);
  });
  kernelOnly("somebody who was asked in a memory that is merged is still asked, once, about the one that stays", async () => {
    const t = await tagged(), a = await memory(t.owner), open = () => rows<Row>(`SELECT action_url,metadata->>'memoryId' AS m FROM notifications WHERE user_id='${t.who}' AND event_type='trip.memory_tagged' AND dismissed_at IS NULL`);
    assert.equal(open().length, 1);
    const key = randomUUID(), merge = () => call(t.owner, "POST", "/memories/merge", { survivorId: a, absorbedIds: [t.m] }, key);
    const first = await merge();
    assert.equal(first.status, 200, got(first));
    await settled();
    assert.deepEqual(open(), [{ action_url: `/memory/${a}`, m: a }]);
    assert.equal(scalar(`SELECT status FROM memory_tags WHERE memory_id='${a}' AND tagged_user_id='${t.who}'`), "pending");
    assert.equal((await call(t.who, "PATCH", `/memories/${a}/tags/${t.who}`, { action: "approve" })).status, 200);
    // Asked in three memories, that is still one question about the one that stays: its own.
    const u = await tagged(), more = [await memory(u.owner, { taggedUserIds: [u.who] }), await memory(u.owner, { taggedUserIds: [u.who] })];
    const asked = () => rows<Row>(`SELECT id,metadata->>'memoryId' AS m FROM notifications WHERE user_id='${u.who}' AND event_type='trip.memory_tagged' AND dismissed_at IS NULL`);
    const own = asked().find((n) => n.m === u.m);
    assert.deepEqual([asked().length, Boolean(own)], [3, true]);
    assert.equal((await call(u.owner, "POST", "/memories/merge", { survivorId: u.m, absorbedIds: more })).status, 200);
    await settled();
    assert.deepEqual(asked(), [own]);
  });
  kernelOnly("a memory is split once when the same tap comes twice at once", async () => {
    const owner = person("memoryowner"), m = await memory(owner), photos: string[] = [];
    for (const n of [1, 2]) photos.push((await call(owner, "POST", `/memories/${m}/items`, { mediaUrl: PHOTO + n, mediaType: "image/jpeg", position: n })).body.item.id);
    const key = randomUUID(), answers = await Promise.all([1, 2, 3].map(() => call(owner, "POST", `/memories/${m}/split`, { itemIds: [photos[0]] }, key)));
    for (const r of answers) assert.deepEqual([Math.floor(r.status / 100), r.body], [2, { ...answers[0]!.body, duplicate: r.body.duplicate }], got(r));
    assert.equal(live(owner), 2);
  });
  kernelOnly("a memory whose place was corrected is passed over when old memories are brought in, and the others follow", async () => {
    const owner = person("memoryowner"), ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push(await memory(owner));
    ids.sort();
    exec(`UPDATE memories SET source_mode='LEGACY_IMPORTED' WHERE owner_id='${owner}';
      INSERT INTO memory_corrections(memory_id,owner_id,field,kind,place_id,source) VALUES('${ids[1]}','${owner}','place','reject','x','memory_edit')`);
    const created = await call(owner, "POST", "/memory-import-batches", { source: "existing_legacy_memories", memoryIds: ids });
    assert.equal(Math.floor(created.status / 100), 2, got(created));
    const step = await call(owner, "POST", `/memory-import-batches/${created.body.batch.id}/step`, { checkpoint: 0, limit: 25 });
    assert.equal(step.status, 200, got(step));
    assert.deepEqual(rows(`SELECT status,checkpoint,total,last_error_code FROM memory_import_batches WHERE owner_id='${owner}'`), [{ status: "completed", checkpoint: 3, total: 3, last_error_code: null }]);
    assert.equal(count(`memory_corrections WHERE memory_id='${ids[1]}'`), 1);
    assert.equal(live(owner), 3);
  });
}

function merges(): void {
  kernelOnly("a merge that is asked again after a lost answer says the same", async () => {
    const owner = person("memoryowner"), a = await memory(owner), b = await memory(owner), key = randomUUID();
    const merge = (who = owner, k = key) => call(who, "POST", "/memories/merge", { survivorId: a, absorbedIds: [b] }, k);
    const first = await merge(), again = await merge();
    assert.equal(first.status, 200, got(first));
    assert.deepEqual([again.status, again.body], [200, { ...first.body, duplicate: true }], got(again));
    assert.equal((await merge(owner, randomUUID())).status, 404, "another merge of a memory that is gone");
    assert.equal((await merge(person("other"))).status, 404);
    assert.equal((await call(owner, "DELETE", `/memories/${b}`)).status, 404, "one that was merged is not deleted: its photos are in the other one");
  });
}

// ── Remember together ────────────────────────────────────────────────────────

function together(): void {
  async function invited() {
    const t = await tagged();
    assert.equal((await t.say(t.who, "approve")).status, 200);
    assert.equal(Math.floor((await call(t.owner, "POST", `/memories/${t.m}/shared-experience/invitations`, { userId: t.who })).status / 100), 2);
    const inv = scalar(`SELECT id FROM memory_shared_experience_invitations WHERE invitee_id='${t.who}'`)!;
    return { ...t, inv, answer: (what: string, who = t.who) => call(who, "POST", `/shared-experience-invitations/${inv}/${what}`, {}) };
  }
  both("yes, no and leaving, each said twice, get the same answer twice", async () => {
    const t = await invited(), yes = await t.answer("accept"), yesAgain = await t.answer("accept");
    assert.equal(yes.status, 200, got(yes));
    assert.deepEqual([yesAgain.status, yesAgain.body], [200, yes.body], got(yesAgain));
    assert.equal((await t.answer("decline")).status, 404, "a no after the yes is not taken for the yes");
    assert.equal((await t.answer("accept", person("other"))).status, 404);
    const other = person("other"), leave = (who = t.who) => call(who, "POST", `/shared-experiences/${yes.body.experienceId}/leave`, {});
    const b = await invited(), no = await b.answer("decline"), noAgain = await b.answer("decline");
    assert.deepEqual([no.status, noAgain.status, noAgain.body], [200, 200, no.body], got(noAgain));
    assert.equal((await b.answer("accept")).status, 404);
    // A second guest, so that the shared memory is still there after the first one left.
    exec(`INSERT INTO memory_tags(memory_id,tagged_user_id,status) VALUES('${t.m}','${other}','approved')`);
    assert.equal(Math.floor((await call(t.owner, "POST", `/memories/${t.m}/shared-experience/invitations`, { userId: other })).status / 100), 2);
    const theirs = scalar(`SELECT id FROM memory_shared_experience_invitations WHERE invitee_id='${other}'`);
    assert.equal((await call(other, "POST", `/shared-experience-invitations/${theirs}/accept`, {})).status, 200);
    const left = await leave(), leftAgain = await leave();
    assert.deepEqual([left.status, leftAgain.status, leftAgain.body], [200, 200, left.body], got(leftAgain));
    assert.equal((await leave(person("stranger"))).status, 404);
  });
  both("an invitation goes away with the name: neither side still sees it", async () => {
    const t = await invited();
    const listed = async () => ((await call(t.who, "GET", "/me/shared-experience-invitations")).body.invitations as Row[]).length;
    const pending = async () => ((await call(t.owner, "GET", `/memories/${t.m}/shared-experience`)).body.sharedExperience?.pending ?? []).length;
    assert.deepEqual([await listed(), await pending()], [1, 1]);
    const blind = await without(/FROM public\."memory_tags"/, () => call(t.who, "GET", "/me/shared-experience-invitations"));
    assert.equal(blind.status, 503, got(blind));
    assert.equal((await t.say(t.owner, "remove")).status, 200);
    assert.deepEqual([await listed(), await pending()], [0, 0]);
    assert.equal((await t.answer("accept")).status, 404);
  });
}

// ── The update itself ────────────────────────────────────────────────────────

function update(): void {
  it("can be run twice, undone and run again; the kernel is as it was, and everything is ready", () => {
    const ready = () => READY.map((f) => scalar(`SELECT public.${f}()`));
    const kernels = () => rows(`SELECT p.proname,md5(p.prosrc) AS m,p.proacl::text AS rights,p.proconfig FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('memory_kernel_execute','memory_graph_kernel_execute','highlight_kernel_execute','highlight_create_execute','memory_import_batches_step') ORDER BY 1`);
    const stored = () => rows("SELECT (SELECT count(*) FROM memories) AS m,(SELECT count(*) FROM memory_items) AS i,(SELECT count(*) FROM memory_tags) AS t,(SELECT count(*) FROM memory_command_receipts) AS r,(SELECT count(*) FROM highlights) AS h,(SELECT count(*) FROM stories) AS s");
    const mine = kernels(), all = stored();
    assert.deepEqual(ready(), ["t", "t", "t", "t"]);
    run(MIGRATION());
    assert.deepEqual([kernels(), ready()], [mine, ["t", "t", "t", "t"]]);
    run(ROLLBACK());
    const before = kernels();
    assert.equal(installed(), false);
    assert.notDeepEqual(before, mine);
    assert.deepEqual(ready(), ["t", "t", "t", "t"]);
    assert.match(psql(ROLLBACK()).stderr, /4475 is not installed/);
    assert.deepEqual(kernels(), before);
    run(MIGRATION());
    assert.deepEqual([kernels(), ready(), stored()], [mine, ["t", "t", "t", "t"], all]);
  });
  it("only the server may call the new function", () => {
    assert.deepEqual(rows(`SELECT has_function_privilege('anon',f,'EXECUTE') AS a,has_function_privilege('authenticated',f,'EXECUTE') AS b,has_function_privilege('service_role',f,'EXECUTE') AS c FROM (SELECT 'public.insert_trip_memory_once(jsonb)'::text AS f) x`), [{ a: false, b: false, c: true }]);
  });
}

// ── The two structures ───────────────────────────────────────────────────────

for (const withMigration of [false, true]) {
  describe(`memories, highlights and stories, ${withMigration ? "with" : "without"} 4475`, { skip }, () => {
    const copy = `memory_decisions_${withMigration ? "with" : "without"}`;
    before(() => open(copy, withMigration));
    after(() => close(copy));
    beforeEach(() => _resetRateLimit());
    describe("stories", stories);
    describe("highlights", highlights);
    describe("memories", () => memories(withMigration));
    describe("merging", merges);
    describe("remembering together", together);
    if (withMigration) describe("the update", update);
  });
}
