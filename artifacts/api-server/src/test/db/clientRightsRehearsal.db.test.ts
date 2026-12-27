/**
 * A rehearsal, on a throwaway local database, of the five suites that ask a hosted test project
 * what a signed-in person may write directly:
 *   passportMemorySelfVerification, passportPostcardLocationVerification,
 *   passportPostcardStatusModeration, passportStampSelfVerification, portavaFeaturedWriteBoundary.
 *
 * THIS DOES NOT REPLACE THE HOSTED RUN. Those five need a project and its keys, and skip without
 * them. Here the roles, rights, row rules and triggers are the ones the migrations leave, but there
 * is no real gateway, no real sign-in and no real token, and nothing here can say which migrations a
 * hosted project has. docs/qualification/hosted-client-rights-run.md says how to run them there.
 *
 * Each case makes the same calls, through the same supabase-js client, as the hosted case of the
 * same name, and expects the same answer; the last case of the file compares the names. A hosted
 * case that walks through a list is split, one case for each entry. The requests become SQL in
 * postgrestSqlBridge.ts. All of a case runs in one transaction, each request behind a savepoint and
 * under the caller's role and claims, and the transaction is always rolled back.
 *
 * A refusal proves something only if it can fail, so every case then runs again in other worlds:
 *   holds  a right that must NOT be enough. Reading alone is always among them: a change names its
 *          row by id, so without it a refusal could be about reading that id.
 *   opens  the right, or the right and the row rule, that is missing. With it the hosted assertion
 *          has to fail, and for a write the rows of the table must really have changed.
 *
 * Run: LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/clientRightsRehearsal.db.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { grantsBefore4399 } from "./clientRights.js";
import { HAVE_DB, LOCAL_DB_URL } from "./localDb.js";
import { lit, makeBridge, type Bridge } from "./postgrestSqlBridge.js";

/** The clients of a hosted suite: the service key, the signed-in person and the public key. */
interface Callers { admin: SupabaseClient; user: SupabaseClient; anon: SupabaseClient }
interface Case { title: string; run(c: Callers): Promise<void>; holds?: string[]; opens: string; fails?: RegExp }
interface Suite { file: string; table: string; seed(c: Callers): Promise<void>; cases: Case[] }

const OWNER = randomUUID(), STRANGER = randomUUID(), POST = randomUUID(), ROW = randomUUID();
const MEMORIES = "passport_memories", CARDS = "passport_postcards", STAMPS = "passport_stamps", FEATURED = "portava_featured";

function assertDenied(error: any, what: string): void {
  assert.ok(error, `${what}: expected a permission error, got success`);
  const code = String(error.code ?? ""), msg = String(error.message ?? "").toLowerCase();
  assert.ok(code === "42501" || msg.includes("permission denied"), `${what}: expected 42501, got code=${code} msg=${error.message}`);
}
async function read(c: Callers, table: string, id = ROW): Promise<any> {
  const { data, error } = await c.admin.from(table).select("*").eq("id", id).maybeSingle();
  assert.ifError(error);
  return data ?? null;
}
async function insert(c: Callers, table: string, row: Record<string, unknown>): Promise<void> {
  const { error } = await c.admin.from(table).insert(row);
  if (error) throw new Error(`fixture ${table}: ${error.message}`);
}
const post = (c: Callers, id: string, author: string) => insert(c, "posts", { id, author_id: author, content: "h", status: "active" });

const may = (table: string, rights: string, who = "authenticated") => `GRANT SELECT, ${rights} ON public.${table} TO ${who};`;
const anyRow = (table: string, who = "authenticated") => `CREATE POLICY rehearsal_any_row ON public.${table} TO ${who} USING (true) WITH CHECK (true);`;

/** The signed-in person changes a row of their own: refused, and the row stays as it was. */
const refused = (table: string, title: string, change: Record<string, unknown>, opens: string, holds: string[] = []): Case => ({
  title, opens, holds,
  async run(c) {
    const before = await read(c, table);
    const { error } = await c.user.from(table).update(change).eq("id", ROW);
    assertDenied(error, Object.keys(change).join("+"));
    assert.deepEqual(await read(c, table), before);
  },
});
/** The hosted suites accept a refusal or an update of no row. Rights alone may only give the second. */
const strangers = (table: string, title: string, row: Record<string, unknown>, change: Record<string, unknown>): Case => {
  const [column] = Object.keys(change), rights = may(table, `UPDATE (${column})`);
  return {
    title, holds: [rights], opens: rights + anyRow(table),
    async run(c) {
      const other = randomUUID();
      if (table === CARDS) await post(c, row.post_id as string, STRANGER);
      await insert(c, table, { id: other, user_id: STRANGER, ...row });
      const { error } = await c.user.from(table).update(change).eq("id", other);
      if (!error) assert.equal((await read(c, table, other))?.[column!], row[column!]);
    },
  };
};
/** The platform's own role still does it. Here the missing right is taken away instead of given. */
const service = (table: string, title: string, change: Record<string, unknown>): Case => ({
  title, fails: /permission denied/, opens: `REVOKE UPDATE ON public.${table} FROM service_role;`,
  async run(c) {
    const { error } = await c.admin.from(table).update(change).eq("id", ROW);
    assert.ifError(error);
    const now = await read(c, table);
    for (const [column, value] of Object.entries(change)) assert.equal(now?.[column], value);
  },
});
const anonWrite = (table: string, title: string, change: Record<string, unknown>): Case => ({
  title, holds: [`GRANT SELECT ON public.${table} TO anon;`], opens: may(table, "UPDATE", "anon") + anyRow(table, "anon"),
  async run(c) {
    const { error } = await c.anon.from(table).update(change).eq("id", ROW);
    assertDenied(error, "anon-update");
  },
});
const anonRead = (table: string, title: string, column: string, value: string, opens = `GRANT SELECT ON public.${table} TO anon;`): Case => ({
  title, fails: /got success/, opens,
  async run(c) {
    const { error } = await c.anon.from(table).select("id").eq(column, value).limit(1);
    assertDenied(error, "anon-select");
  },
});
const refusedInsert = (table: string, title: string, row: () => Record<string, unknown>, opens: string, holds: string[] = []): Case => ({
  title, opens, holds,
  async run(c) {
    const values = row();
    if (table === CARDS) await post(c, values.post_id as string, OWNER);
    const { error } = await c.user.from(table).insert(values);
    assertDenied(error, "insert");
  },
});

// What the owner could still edit until 4399. For a content case that right is the missing one; for
// a protected column it must not be enough, which is what 2149 to 2152 were for.
const edits = Object.fromEntries([MEMORIES, CARDS, STAMPS].map((t) => [t, grantsBefore4399(t)])) as Record<string, string>;
const at = new Date().toISOString();

const card = { id: ROW, post_id: POST, user_id: OWNER, media_url: "https://x/y.jpg", caption: "before" };
const CHECKED = { location_verified: true, verification_method: "gps_current_location", verified_distance_meters: 0, verified_at: at };
const pending = { id: ROW, post_id: POST, category: "best_video", status: "pending_permission" };
const approved = { status: "approved", approved_by: STRANGER };
// Row level security is off on this table in one hosted project (see the header of that suite).
const NO_ROW_RULES = `ALTER TABLE public.${FEATURED} DISABLE ROW LEVEL SECURITY;`;

const SUITES: Suite[] = [
  {
    file: "passportMemorySelfVerification", table: MEMORIES,
    seed: (c) => insert(c, MEMORIES, { id: ROW, user_id: OWNER, title: "before", status: "suggested", visibility: "private", verification_level: "unverified", suggestion_reason: "sys-reason" }),
    cases: [
      refused(MEMORIES, "owner cannot self-set verification_level", { verification_level: "verified" }, may(MEMORIES, "UPDATE (verification_level)"), [edits[MEMORIES]!]),
      refused(MEMORIES, "owner cannot self-set suggestion_reason (system provenance)", { suggestion_reason: "forged" }, may(MEMORIES, "UPDATE (suggestion_reason)"), [edits[MEMORIES]!]),
      ...[{ status: "active" }, { status: "dismissed" }, { visibility: "public" }, { title: "mine", description: "d", city: "Cebu" }].map((change) =>
        refused(MEMORIES, `owner cannot accept, dismiss, publish or edit a memory directly: the API does (4399): ${Object.entries(change)[0]!.join(" ")}`, change, edits[MEMORIES]!)),
      refused(MEMORIES, "a mixed content+verification UPDATE fails atomically", { title: "smuggle", verification_level: "verified" }, may(MEMORIES, "UPDATE (title, verification_level)"), [edits[MEMORIES]!]),
      refusedInsert(MEMORIES, "owner cannot create a memory directly (4399)", () => ({ user_id: OWNER, title: "new", status: "active", visibility: "public" }), edits[MEMORIES]!),
      strangers(MEMORIES, "owner cannot mutate a stranger's memory", { title: "theirs" }, { title: "hijack" }),
      service(MEMORIES, "the service role can still assign platform verification", { verification_level: "verified" }),
    ],
  },
  {
    file: "passportPostcardLocationVerification", table: CARDS,
    seed: async (c) => { await post(c, POST, OWNER); await insert(c, CARDS, { ...card, location_verified: false, verification_method: "unavailable", status: "active" }); },
    cases: [
      ...[{ location_verified: true }, { verification_method: "gps_current_location" }, { verified_distance_meters: 0 }, { stamp_eligible: true }].map((change) =>
        refused(CARDS, `owner cannot self-set ${Object.keys(change)[0]}`, change, may(CARDS, `UPDATE (${Object.keys(change)[0]})`), [edits[CARDS]!])),
      refused(CARDS, "owner cannot self-set the whole verification tuple together", CHECKED, may(CARDS, `UPDATE (${Object.keys(CHECKED).join(", ")})`), [edits[CARDS]!]),
      refused(CARDS, "owner cannot self-assign stamp_revoked_by (moderator field)", { stamp_revoked: false, stamp_revoked_by: OWNER }, may(CARDS, "UPDATE (stamp_revoked, stamp_revoked_by)"), [edits[CARDS]!]),
      refused(CARDS, "a mixed content+verification UPDATE fails atomically", { caption: "smuggle", location_verified: true }, may(CARDS, "UPDATE (caption, location_verified)"), [edits[CARDS]!]),
      refused(CARDS, "owner cannot edit postcard content directly either: the API does (4399)", { caption: "mine", note: "n", visibility: "public" }, edits[CARDS]!),
      strangers(CARDS, "owner cannot mutate a stranger's postcard", { post_id: randomUUID(), media_url: "https://x/o.jpg", caption: "theirs" }, { caption: "hijack" }),
      service(CARDS, "the service role can still assign platform location verification + stamp eligibility", { location_verified: true, verification_method: "gps_current_location", stamp_eligible: true }),
      anonWrite(CARDS, "anon cannot write", { location_verified: true }),
    ],
  },
  {
    file: "passportPostcardStatusModeration", table: CARDS,
    seed: async (c) => { await post(c, POST, OWNER); await insert(c, CARDS, { ...card, status: "reported", visibility: "public" }); },
    cases: [
      refused(CARDS, "owner cannot restore a reported postcard to active (moderation bypass closed)", { status: "active" }, may(CARDS, "UPDATE (status)"), [edits[CARDS]!]),
      ...["deleted", "hidden"].map((status) => refused(CARDS, `owner cannot set status to any value: ${status}`, { status }, may(CARDS, "UPDATE (status)"), [edits[CARDS]!])),
      {
        title: "a reported postcard cannot be made public-feed-eligible by a client mutation", holds: [edits[CARDS]!], opens: may(CARDS, "UPDATE (status)"),
        async run(c) {
          await c.user.from(CARDS).update({ status: "active" }).eq("id", ROW);
          const { data, error } = await c.admin.from(CARDS).select("id").eq("id", ROW).eq("status", "active").eq("visibility", "public");
          assert.ifError(error);
          assert.equal(data!.length, 0, "the reported postcard must not be feed-eligible");
        },
      },
      refused(CARDS, "a mixed content+status PATCH fails atomically", { caption: "smuggle", status: "active" }, may(CARDS, "UPDATE (caption, status)"), [edits[CARDS]!]),
      refused(CARDS, "owner cannot edit content directly either: the API does (4399)", { note: "n", visibility: "private", caption: "mine" }, edits[CARDS]!),
      {
        title: "a postcard is created through the API only, and starts active (4399)", opens: edits[CARDS]!,
        async run(c) {
          const row = { post_id: randomUUID(), user_id: OWNER, media_url: "https://x/new.jpg", caption: "c" };
          await post(c, row.post_id, OWNER);
          const { error } = await c.user.from(CARDS).insert(row);
          assertDenied(error, "insert");
          const { error: svcErr } = await c.admin.from(CARDS).insert(row);
          assert.ifError(svcErr);
          const { data } = await c.admin.from(CARDS).select("status").eq("post_id", row.post_id).single();
          assert.equal((data as any)?.status, "active", "the created postcard must get the safe default status");
        },
      },
      refusedInsert(CARDS, "owner cannot forge status at INSERT time", () => ({ post_id: randomUUID(), user_id: OWNER, media_url: "https://x/f.jpg", status: "active" }),
        may(CARDS, "INSERT (post_id, user_id, media_url, status)"), [edits[CARDS]!]),
      strangers(CARDS, "owner cannot mutate a stranger's postcard status", { post_id: randomUUID(), media_url: "https://x/o.jpg", status: "reported" }, { status: "active" }),
      service(CARDS, "the service role can still transition moderation status", { status: "active" }),
    ],
  },
  {
    file: "passportStampSelfVerification", table: STAMPS,
    seed: (c) => insert(c, STAMPS, { id: ROW, user_id: OWNER, stamp_type: "destination", verification_level: "unverified", visibility: "private", city: "Cebu" }),
    cases: [
      ...[{ verification_level: "verified" }, { source_type: "admin" }, { artwork_override: { x: 1 } }].map((change) =>
        refused(STAMPS, `owner cannot self-set ${Object.keys(change)[0]}`, change, may(STAMPS, `UPDATE (${Object.keys(change)[0]})`), [edits[STAMPS]!])),
      refused(STAMPS, "a mixed content+verification UPDATE fails atomically", { city: "Davao", verification_level: "verified" }, may(STAMPS, "UPDATE (city, verification_level)"), [edits[STAMPS]!]),
      refused(STAMPS, "owner cannot edit stamp content directly either: the API does (4399)", { visibility: "public", city: "Manila" }, edits[STAMPS]!),
      refusedInsert(STAMPS, "owner cannot create a stamp directly, with a forged verification or without (4399): without", () => ({ user_id: OWNER, stamp_type: "event", city: "Baguio", visibility: "private" }), edits[STAMPS]!),
      refusedInsert(STAMPS, "owner cannot create a stamp directly, with a forged verification or without (4399): with", () => ({ user_id: OWNER, stamp_type: "event", city: "Baguio", visibility: "private", verification_level: "verified" }),
        may(STAMPS, "INSERT (user_id, stamp_type, city, visibility, verification_level)"), [edits[STAMPS]!]),
      strangers(STAMPS, "owner cannot mutate a stranger's stamp", { stamp_type: "destination", city: "theirs" }, { city: "hijack" }),
      service(STAMPS, "the service role can still assign platform verification", { verification_level: "verified", source_type: "admin" }),
      anonRead(STAMPS, "anon neither reads nor writes stamps (4399): reads", "visibility", "public", edits[STAMPS]!),
      anonWrite(STAMPS, "anon neither reads nor writes stamps (4399): writes", { verification_level: "verified" }),
    ],
  },
  {
    // The post is the owner's and the signed-in caller is the stranger; see `user` below.
    file: "portavaFeaturedWriteBoundary", table: FEATURED,
    seed: async (c) => { await insert(c, "posts", { id: POST, author_id: OWNER, status: "active", visibility: "public" }); await insert(c, FEATURED, pending); },
    cases: [
      {
        ...refusedInsert(FEATURED, "a stranger cannot self-INSERT an approved featured row", () => ({}), may(FEATURED, "INSERT") + anyRow(FEATURED), [may(FEATURED, "INSERT"), NO_ROW_RULES]),
        async run(c) {
          const { error } = await c.user.from(FEATURED).insert({ post_id: POST, category: "best_hidden_gem", ...approved });
          assertDenied(error, "self-insert-approved");
          const { data } = await c.admin.from(FEATURED).select("id").eq("post_id", POST).eq("category", "best_hidden_gem");
          assert.equal(data!.length, 0, "no self-featured row must be created");
        },
      },
      refused(FEATURED, "a stranger cannot approve a pending featured row", approved, may(FEATURED, "UPDATE") + anyRow(FEATURED), [NO_ROW_RULES]),
      {
        title: "a stranger cannot DELETE a featured row", holds: [NO_ROW_RULES], opens: may(FEATURED, "DELETE") + anyRow(FEATURED),
        async run(c) {
          const { error } = await c.user.from(FEATURED).delete().eq("id", ROW);
          assertDenied(error, "delete");
          assert.ok(await read(c, FEATURED), "featured row must survive");
        },
      },
      {
        title: "an upsert (alternate form) does not bypass the boundary", holds: [NO_ROW_RULES, may(FEATURED, "INSERT") + anyRow(FEATURED)], opens: may(FEATURED, "INSERT, UPDATE") + anyRow(FEATURED),
        async run(c) {
          const { error } = await c.user.from(FEATURED).upsert({ post_id: POST, category: "best_photo", ...approved });
          assertDenied(error, "upsert");
        },
      },
      anonWrite(FEATURED, "anon can neither write nor read this table directly: write", { status: "approved" }),
      { ...anonRead(FEATURED, "anon can neither write nor read this table directly: read", "id", ROW), holds: [NO_ROW_RULES] },
      service(FEATURED, "the service role can still approve a featured row", { status: "approved", approved_by: OWNER }),
    ],
  },
];

/** The bridge reads back every column of a changed row. The gateway does that only when asked for the
 * rows and otherwise returns a constant, which needs no right to read. None of these calls asks. */
const minimal = (sql: string) => (sql.endsWith("SELECT 'null'::text") ? sql.replace(/RETURNING (_t0\.)?\*\)/g, "RETURNING 1)") : sql);

describe("client rights rehearsal", { skip: HAVE_DB ? false : "LOCAL_DB_URL is not set" }, () => {
  let pg: Client;
  let table = "", clientWrote = false;
  const bridges: Bridge[] = [];
  const contents = async () => (await pg.query(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.id), '')) AS h FROM public.${table} t`)).rows[0].h;
  // One hosted request is one transaction. Here it is one savepoint inside the case's transaction.
  const engine = {
    async request(statements: string[], role: string, claims: Record<string, unknown>): Promise<string> {
      const before = await contents();
      await pg.query("SAVEPOINT request");
      try {
        await pg.query(`SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
        let last: any;
        for (const s of statements) last = await pg.query(minimal(s));
        await pg.query("SET LOCAL ROLE NONE; SELECT set_config('request.jwt.claims', '', true); RELEASE SAVEPOINT request");
        if (role !== "service_role" && (await contents()) !== before) clientWrote = true;
        const v = Object.values(last?.rows?.[0] ?? { v: null })[0];
        return typeof v === "string" ? v : JSON.stringify(v ?? null);
      } catch (e) { await pg.query("ROLLBACK TO SAVEPOINT request; RELEASE SAVEPOINT request"); throw e; }
    },
    query: async (text: string) => (await pg.query(text)).rows,
  };
  const as = (role: "service_role" | "authenticated" | "anon", sub?: string) => {
    const bridge = makeBridge(engine, { url: "http://client-rights.invalid", tokens: () => ({}), role, sub });
    bridges.push(bridge);
    return bridge.client as SupabaseClient;
  };
  let admin: SupabaseClient, anon: SupabaseClient, owner: SupabaseClient, stranger: SupabaseClient;

  /** The case in a world of its own; `change` is SQL run by the database owner once the rows are there. */
  async function rehearse(suite: Suite, one: Case, change = ""): Promise<void> {
    const callers = { admin, anon, user: suite.table === FEATURED ? stranger : owner };
    table = suite.table;
    await pg.query("BEGIN; SET CONSTRAINTS ALL IMMEDIATE");
    try {
      await pg.query(`INSERT INTO auth.users (id, email) VALUES ('${OWNER}', '${OWNER}@local.test'), ('${STRANGER}', '${STRANGER}@local.test')`);
      for (const [id, tag] of [[OWNER, "owner"], [STRANGER, "stranger"]] as const) {
        const { error } = await admin.from("profiles").upsert({ id, handle: `${tag}_${id.slice(0, 8)}`, username: `${tag}_${id.slice(0, 8)}`, name: tag }, { onConflict: "id" });
        if (error) throw new Error(`fixture profile: ${error.message}`);
      }
      await suite.seed(callers);
      if (change) await pg.query(change);
      clientWrote = false;
      await one.run(callers);
    } finally { await pg.query("ROLLBACK"); }
  }

  before(async () => {
    pg = new Client({ connectionString: LOCAL_DB_URL, options: "-c search_path=public,extensions" });
    await pg.connect();
    admin = as("service_role"); anon = as("anon"); owner = as("authenticated", OWNER); stranger = as("authenticated", STRANGER);
  });
  after(async () => { await pg?.end(); });

  for (const suite of SUITES) describe(suite.file, () => {
    for (const one of suite.cases) {
      it(one.title, async () => {
        const client = one.title.startsWith("the service role") ? [] : [`GRANT SELECT ON public.${suite.table} TO authenticated;`];
        for (const change of ["", ...client, ...(one.holds ?? [])]) {
          await rehearse(suite, one, change);
          assert.equal(clientWrote, false, `a client changed a row with: ${change || "nothing added"}`);
        }
      });
      it(`${one.title} | and the case fails when the database is opened`, async () => {
        await assert.rejects(rehearse(suite, one, one.opens), (e: any) => {
          assert.equal(e?.code, "ERR_ASSERTION", String(e?.stack ?? e));
          assert.match(e.message, one.fails ?? /./);
          return true;
        });
        assert.equal(clientWrote, !one.fails, "the write has to go through, not merely lose its error");
      });
    }
  });

  it("leaves nothing behind, and every request was one the bridge knows", async () => {
    const { rows } = await pg.query(`SELECT (SELECT count(*) FROM auth.users WHERE id IN ('${OWNER}', '${STRANGER}'))::int AS users,
      (SELECT count(*) FROM pg_policy WHERE polname = 'rehearsal_any_row')::int AS policies`);
    assert.deepEqual(rows, [{ users: 0, policies: 0 }]);
    assert.deepEqual(bridges.flatMap((b) => b.unmodelled), []);
  });
});

// Needs no database: a hosted case that is added or renamed has to be rehearsed too.
it("every case of the five hosted suites is rehearsed, and no other", () => {
  for (const { file, cases } of SUITES) {
    const source = readFileSync(new URL(`../${file}.test.ts`, import.meta.url), "utf8");
    const hosted = [...source.matchAll(/\bit\(\s*(["'`])((?:(?!\1).)*)\1/g)].map((m) => m[2]!);
    assert.ok(hosted.length > 5, `${file}: found ${hosted.length} cases`);
    const patterns = hosted.map((t) => new RegExp(`^${t.split(/\$\{\w+\}/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\w+")}(: .+)?$`));
    assert.deepEqual(hosted.filter((_, i) => !cases.some((c) => patterns[i]!.test(c.title))), [], `${file}: not rehearsed`);
    assert.deepEqual(cases.map((c) => c.title).filter((t) => !patterns.some((p) => p.test(t))), [], `${file}: not in the hosted suite`);
  }
});
