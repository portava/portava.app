/**
 * The four live suites that may only reach the CI project (lib/ciSupabaseGuard.mjs, which this file
 * leaves alone), asked of the disposable local database instead: the real services and the real
 * supabase-js client, over a real PostgREST, on the replayed schema.
 *
 *   inputAssistanceSelectionMemoryLiveDb   wallSessionIntentLiveDb
 *   compassMemoryClientBoundary            profileRoleNotSelfWritable
 *
 * No sign-in server runs here: people are made in SQL and their tokens signed below.
 * Run through scripts/local-db/run-tests.sh with TRIPS_LOCAL_POSTGREST set.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { HAVE_DB, LOCAL_DB_URL, atEnd, exec, idList, scalar, seedUser } from "./localDb.ts";
import { pressedPostgresServer } from "./pressedPostgres.ts";
import { fetchSelectionMemory, recordSelection } from "../../lib/inputAssistance/personalization.ts";
import { resolvePolicy } from "../../lib/inputAssistance/policyRegistry.ts";
import { clearStoredIntent, getStoredIntent, parseIntent, setStoredIntent } from "../../services/wall/WallSessionIntentService.ts";
import type { StructuredIntent } from "../../lib/wallProjection.ts";

const CITY = "11111111-1111-4111-8111-111111111111", OTHER_CITY = "22222222-2222-4222-8222-222222222222";
const NOBODY = "00000000-0000-4000-8000-000000000000";

let gateway: ChildProcess;
let service: SupabaseClient, anon: SupabaseClient;
let as: (user: string) => SupabaseClient;
let me = "", other = "";

describe("the guarded live suites, on the local database", { skip: !HAVE_DB }, () => {
  before(async () => {
    const database = pressedPostgresServer(LOCAL_DB_URL).toString(); // refuses any server but one on this computer
    const binary = process.env["TRIPS_LOCAL_POSTGREST"];
    assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((done) => probe.close(() => done()));
    const rest = `http://127.0.0.1:${port}`, secret = randomBytes(32).toString("hex");
    const client = (claims: object) => {
      const body = [{ alg: "HS256", typ: "JWT" }, { ...claims, exp: Math.floor(Date.now() / 1000) + 600 }]
        .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
      return createClient(rest, `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (url, init) => fetch(String(url).replace("/rest/v1/", "/"), init) },
      });
    };
    gateway = spawn(binary, [], { stdio: "ignore", env: { ...process.env, PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon",
      PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_JWT_SECRET: secret } });
    service = client({ role: "service_role" });
    anon = client({ role: "anon" });
    as = (user) => client({ role: "authenticated", sub: user });
    let ready = false;
    for (let i = 0; i < 300 && !ready && gateway.exitCode === null; i++) {
      ready = !(await service.from("feature_flags").select("flag").limit(1)).error;
      if (!ready) await new Promise((done) => setTimeout(done, 100));
    }
    assert.ok(ready, "the local database gateway did not start");
    atEnd("the memories", () => `DELETE FROM public.compass_memories WHERE user_id IN (${idList([me, other])});`);
    me = seedUser("live_me");
    other = seedUser("live_other");
  });
  after(async () => { // localDb takes the rows out once this process ends, so nothing may keep it running
    if (gateway && gateway.exitCode === null) { gateway.kill("SIGKILL"); await once(gateway, "exit"); } // PostgREST does not always end on SIGTERM, and it keeps nothing
  });

  describe("the places a person picked (input_selection_history)", () => {
    const pick = (entityId: string, query: string, label: string | null) => recordSelection(service, resolvePolicy("city_picker")!,
      { userId: me, context: "city_picker", entityType: "city", entityId, query, label });
    const row = () => scalar(`SELECT count(*) || '|' || max(selection_count) || '|' || max(label) FROM public.input_selection_history WHERE user_id = '${me}' AND entity_id = '${CITY}'`);

    it("the second pick counts in the same row and keeps the known name", async () => {
      assert.equal((await pick(CITY, "bkk", "Bangkok")).recorded, true);
      assert.equal(row(), "1|1|Bangkok");
      assert.equal((await pick(CITY, "bkk", null)).recorded, true);
      assert.equal(row(), "1|2|Bangkok");
    });
    it("is read back with its count, in its own context only", async () => {
      await pick(OTHER_CITY, "sgn", "Ho Chi Minh City");
      const memory = await fetchSelectionMemory(service, { userId: me, context: "city_picker", max: 200 });
      assert.deepEqual(memory.recentEntities.map((e) => e.entityId).sort(), [CITY, OTHER_CITY]);
      assert.equal(memory.byEntity.get(`city:${CITY}`)?.total, 2);
      assert.equal(memory.byEntity.get(`city:${CITY}`)?.byQuery.get("bkk"), 2);
      assert.equal((await fetchSelectionMemory(service, { userId: me, context: "trip_destination", max: 200 })).isEmpty, true);
    });
    it("a count below one is refused, and no client reads or writes the table", async () => {
      const { error } = await service.from("input_selection_history").update({ selection_count: 0 }).eq("user_id", me);
      assert.equal(error?.code, "23514");
      for (const c of [anon, as(me)]) assert.equal((await c.from("input_selection_history").select("id").limit(1)).error?.code, "42501");
    });
    it("goes with the account, without a sweep", async () => {
      const gone = seedUser("live_gone");
      await recordSelection(service, resolvePolicy("city_picker")!, { userId: gone, context: "city_picker", entityType: "city", entityId: CITY, query: "bkk", label: "Bangkok" });
      const left = () => scalar(`SELECT count(*) FROM public.input_selection_history WHERE user_id = '${gone}'`);
      assert.equal(left(), "1");
      exec(`DELETE FROM auth.users WHERE id = '${gone}';`);
      assert.equal(left(), "0");
    });
  });

  describe("what a person steers the Wall by (wall_session_intents)", () => {
    const intent = (label: string, keyword: string): StructuredIntent => ({ filters: [{ kind: "city", entityId: CITY, label, value: null }],
      keywords: [keyword], sessionScoped: true, createdAt: new Date().toISOString(), resolution: "resolved" });
    const texts = (user: string) => scalar(`SELECT string_agg(raw_text, ',') FROM public.wall_session_intents WHERE user_id = '${user}'`);

    it("is stored, read back unchanged, and replaced by the next one", async () => {
      assert.equal(await setStoredIntent(service, me, intent("Bangkok", "nightlife"), "bangkok nightlife"), true);
      assert.equal(texts(me), "bangkok nightlife");
      const got = await getStoredIntent(service, me);
      assert.deepEqual([got?.filters[0]?.label, got?.filters[0]?.entityId, got?.keywords, got?.sessionScoped], ["Bangkok", CITY, ["nightlife"], true]);
      assert.notEqual(got?.resolution, "engine_unavailable");
      assert.equal(await setStoredIntent(service, me, intent("Lisbon", "museums"), "lisbon museums"), true);
      assert.equal(texts(me), "lisbon museums");
      assert.equal(await getStoredIntent(service, other), null, "nobody else has it");
    });
    it("a refused write is reported as not stored", async () => {
      assert.equal(await setStoredIntent(service, NOBODY, intent("Nowhere", "ghost"), "ghost"), false);
      assert.equal(texts(NOBODY), null);
    });
    it("no client reads the table", async () => {
      for (const c of [anon, as(me)]) assert.equal((await c.from("wall_session_intents").select("user_id").limit(1)).error?.code, "42501");
    });
    it("a typed sentence survives the round trip, and clearing removes it", async () => {
      assert.equal(await setStoredIntent(service, me, await parseIntent(service, me, "bangkok street food"), "bangkok street food"), true);
      const back = await getStoredIntent(service, me);
      assert.ok(back?.sessionScoped && Array.isArray(back.filters) && Array.isArray(back.keywords));
      assert.equal(await clearStoredIntent(service, me), true);
      assert.equal(texts(me), null);
      assert.equal(await getStoredIntent(service, me), null);
    });
  });

  it("Compass memories: nobody but the API reads, changes, adds or removes one", async () => {
    const memory = { user_id: me, scope: "long_term", category: "food", content: "secret", source: "taught", confidence: 0.8 };
    const { data, error } = await service.from("compass_memories").insert(memory).select("id").single();
    assert.ifError(error);
    const id = (data as { id: string }).id;
    for (const c of [anon, as(other), as(me)]) {
      const read = await c.from("compass_memories").select("content").eq("id", id);
      assert.deepEqual(read.data ?? [], []);
      assert.ok((await c.from("compass_memories").update({ confidence: 1 }).eq("id", id)).error);
      assert.ok((await c.from("compass_memories").insert({ ...memory, content: "injected" })).error);
      assert.ok((await c.from("compass_memories").delete().eq("id", id)).error);
    }
    assert.equal(scalar(`SELECT string_agg(content || '|' || confidence::text, ',') FROM public.compass_memories WHERE user_id = '${me}'`), "secret|0.8");
    assert.ifError((await service.from("compass_memories").update({ confidence: 0.95 }).eq("id", id)).error);
    assert.equal(scalar(`SELECT confidence::text FROM public.compass_memories WHERE id = '${id}'`), "0.95");
  });

  it("profiles.role: no way for a person to become an administrator, and the API's way works", async () => {
    const role = (id: string) => scalar(`SELECT role || '|' || coalesce(bio, '') FROM public.profiles WHERE id = '${id}'`);
    const mine = as(me), fresh = seedUser("live_fresh");
    exec(`DELETE FROM public.profiles WHERE id = '${fresh}';`);
    try {
      const tries = {
        alone: await mine.from("profiles").update({ role: "admin" }).eq("id", me),
        "with another column": await mine.from("profiles").update({ bio: "smuggled", role: "admin" }).eq("id", me),
        "another person": await mine.from("profiles").update({ role: "admin" }).eq("id", other),
        upsert: await mine.from("profiles").upsert({ id: me, handle: "upserted", name: "Upserted", role: "admin" }, { onConflict: "id" }),
        "a new row": await as(fresh).from("profiles").insert({ id: fresh, handle: `live_${fresh.slice(0, 8)}`, name: "Fresh", role: "admin" }),
        "the API's function": await mine.rpc("admin_set_profile_role", { target_user_id: me, new_role: "admin" }),
      };
      for (const [way, { error }] of Object.entries(tries)) assert.ok(error, way);
      assert.deepEqual([role(me), role(other), role(fresh)], ["user|", "user|", null]);
      const asked = await mine.rpc("caller_may_write_profile_role");
      assert.deepEqual([asked.error, asked.data], [null, false]);

      const set = (new_role: string) => service.rpc("admin_set_profile_role", { target_user_id: other, new_role });
      assert.ifError((await set("admin")).error);
      assert.equal(role(other), "admin|");
      assert.ok((await set("owner")).error, "an unknown role");
      assert.ifError((await set("user")).error);
      assert.equal(role(other), "user|");
    } finally { exec(`DELETE FROM public.profiles WHERE id = '${fresh}'; DELETE FROM auth.users WHERE id = '${fresh}';`); }
  });
});
