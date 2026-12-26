/**
 * PROPOSED: people's reports become claims again (proposals/intel_promotion_weekly_ids.sql), on a throwaway copy of the
 * real schema.
 *
 * Every report is inserted with the account id, as the server does, and the trigger of 3002 replaces it by the id of the
 * week. Every step is its own psql process, so what is read back was committed by another connection. No test asks only
 * what the function returned: each reads intel_claims.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { runIntelPromotionPass } from "../../lib/intelPromotionScheduler.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, useDatabase } from "./localDb.js";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const CLONE = `intel_promotion_${process.pid}`;
const file = (name: string) => readFileSync(new URL(`./proposals/${name}.sql`, import.meta.url), "utf8");
const APPLY = file("intel_promotion_weekly_ids"), UNDO = file("intel_promotion_weekly_ids.rollback"), REPORT = file("intel_promotion_weekly_ids.report");
const FUNCTION = "public.system_promote_admissible_intel_claims(timestamptz)";
const urlFor = (db: string) => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
const admin = (sql: string) => { useDatabase(urlFor("postgres")); try { exec(sql, { timeoutMs: 180_000 }); } finally { useDatabase(urlFor(CLONE)); } };

interface Report {
  by: string; place: string | null; type?: string; level?: string;
  /** Minutes since it was observed and received. */
  ago?: number;
  /** Which id it carries: that of the week it was received in; this week's, as 3002 gave the rows it found; or, past the trigger, the account's. */
  id?: "week received" | "this week" | "account";
  expiresInMinutes?: number; moderation?: string; zone?: string;
}

describe("PROPOSED: reports become claims again, by the weekly ids that 3002 stores", { skip: !HAVE_DB, timeout: 300_000 }, () => {
  const consenting = randomUUID(), another = randomUUID(), withdrew = randomUUID(), switchedOff = randomUUID(), neverAsked = randomUUID();
  let pool: pg.Pool;

  const place = (): string => { const id = randomUUID(); exec(`INSERT INTO public.places (id, name, normalized_name) VALUES ('${id}', 'Stop', 'stop')`); return id; };
  /** Stores one report as the server does. The trigger waits only for an id that it would not give now; one of an earlier week is still derived by the database. */
  function report(r: Report): void {
    const at = `now() - interval '${r.ago ?? 5} minutes'`, past = r.id === "week received" || r.id === "account";
    const actor = r.id === "week received" ? `public.intel_contributor_token('${r.by}', ${at})` : `'${r.by}'`;
    exec(`BEGIN;
      ${past ? "ALTER TABLE public.intel_observations DISABLE TRIGGER intel_observations_contributor_token;" : ""}
      INSERT INTO public.intel_observations (actor_id, subject_kind, subject_id, zone_id, claim_type, value, source_class, capture_surface,
        moderation_state, observed_at, received_at, expires_at, idempotency_key)
      VALUES (${actor}, '${r.place ? "experience" : "unknown"}', ${r.place ? `'${r.place}'` : "NULL"}, ${r.zone ? `'${r.zone}'` : "NULL"}, '${r.type ?? "crowd.level"}',
        '{"level":"${r.level ?? "busy"}"}', 'firsthand_unverified', 'quick_signal', '${r.moderation ?? "pending"}', ${at}, ${at},
        now() + interval '${r.expiresInMinutes ?? 40} minutes', '${randomUUID()}');
      ${past ? "ALTER TABLE public.intel_observations ENABLE TRIGGER intel_observations_contributor_token;" : ""}
      COMMIT;`);
  }
  const run = () => Number(scalar("SET ROLE service_role; SELECT public.system_promote_admissible_intel_claims()"));
  /** The live claims of a place, as they stand in the table. */
  const claims = (at: string) => rows<{ claim_type: string; level: string; promotion_source: string; source_count: number }>(
    `SELECT claim_type, value->>'level' AS level, promotion_source, source_count FROM public.intel_claims WHERE subject_id = '${at}' AND status = 'active' ORDER BY claim_type, coalesce(zone_id, '')`);
  const installed = () => scalar(`SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid = '${FUNCTION}'::regprocedure`);
  const PROMOTED = [{ claim_type: "crowd.level", level: "busy", promotion_source: "system", source_count: 1 }];

  before(() => {
    admin(`DROP DATABASE IF EXISTS "${CLONE}";`);
    admin(`CREATE DATABASE "${CLONE}" TEMPLATE "${new URL(LOCAL_DB_URL.replace(/^postgres(ql)?:\/\/\//, "http://local/")).pathname.slice(1)}";`);
    exec(UNDO); // a chain that has the repair already starts without it
    for (const id of [consenting, another, withdrew, switchedOff, neverAsked]) {
      exec(`INSERT INTO auth.users (id, email) VALUES ('${id}', '${id}@local.test'); INSERT INTO public.profiles (id, handle, name) VALUES ('${id}', 'ip_${id.slice(0, 8)}', 'Ana') ON CONFLICT (id) DO NOTHING;`);
    }
    exec(`INSERT INTO public.intel_contribution_consent (user_id, enabled, consent_version, consented_at, withdrawn_at) VALUES
      ('${consenting}', true, 'intel_contributions_v1', now() - interval '60 days', NULL), ('${another}', true, 'intel_contributions_v1', now() - interval '60 days', NULL),
      ('${withdrew}', true, 'intel_contributions_v1', now() - interval '60 days', now() - interval '1 day'), ('${switchedOff}', false, 'intel_contributions_v1', now() - interval '60 days', NULL);
      UPDATE public.feature_flags SET enabled = true WHERE flag = 'intel_claim_projection_crowd';`);
    pool = new pg.Pool({ connectionString: urlFor(CLONE), max: 2 });
  });
  after(async () => {
    await pool?.end();
    admin(`DROP DATABASE IF EXISTS "${CLONE}" WITH (FORCE);`);
  });

  it("a consenting person's report becomes a claim. The function of 2174 makes none of it and reports no error", () => {
    const here = place();
    report({ by: consenting, place: here });
    assert.equal(scalar(`SELECT count(*) FROM public.intel_observations WHERE actor_id = '${consenting}'`), "0", "the table must hold the weekly id, not the account");
    assert.equal(run(), 0);
    assert.deepEqual(claims(here), [], "the fault");
    exec(APPLY);
    assert.deepEqual(claims(here), [], "applying the change promotes nothing by itself");
    assert.equal(run(), 1);
    assert.deepEqual(claims(here), PROMOTED);
    assert.equal(run(), 0, "a second run finds nothing waiting");
    assert.deepEqual(claims(here), PROMOTED);
  });

  it("knows a report by the id of an earlier week, by the one that 3002 gave to what it found, and by the account id as 3310 does", () => {
    const [lastWeek, longAgo, relabelled, bare] = [place(), place(), place(), place()];
    const DAY = 24 * 60;
    report({ by: consenting, place: lastWeek, type: "price.cover", ago: 7 * DAY, id: "week received" });
    report({ by: another, place: longAgo, type: "access.dress", ago: 20 * DAY, id: "week received" });
    report({ by: consenting, place: relabelled, type: "access.dress", ago: 15 * DAY, id: "this week" });
    assert.equal(scalar(`SELECT count(DISTINCT actor_id) FROM public.intel_observations WHERE subject_id IN ('${lastWeek}', '${relabelled}')`), "2", "one person, two weeks, two ids");
    report({ by: consenting, place: bare, type: "price.cover", id: "account" });
    run();
    for (const [at, type] of [[lastWeek, "price.cover"], [longAgo, "access.dress"], [relabelled, "access.dress"], [bare, "price.cover"]] as const) {
      assert.deepEqual(claims(at), [{ ...PROMOTED[0], claim_type: type }], type);
    }
  });

  it("promotes nothing of a person who withdrew, switched it off or never agreed, and agrees with 3310 about who that is", () => {
    const at = new Map([consenting, another, withdrew, switchedOff, neverAsked].map((by) => [by, place()]));
    for (const [by, where] of at) report({ by, place: where });
    run();
    for (const [by, where] of at) {
      const yes = by === consenting || by === another;
      assert.deepEqual(claims(where), yes ? PROMOTED : [], yes ? "consents" : "does not consent");
      assert.equal(scalar(`SELECT cardinality(public.intel_consented_contributor_tokens(array_agg(actor_id))) FROM public.intel_observations WHERE subject_id = '${where}'`), yes ? "1" : "0", "3310's answer");
    }
    exec(`UPDATE public.intel_contribution_consent SET enabled = true WHERE user_id = '${switchedOff}'`);
    run();
    assert.deepEqual(claims(at.get(switchedOff)!), PROMOTED, "consent counts from now on, for a report that is still fresh");
  });

  it("a report without a place becomes no claim and does not stop the others", () => {
    const here = place();
    report({ by: consenting, place: null, zone: "geo:16.07,108.22" });
    report({ by: consenting, place: here });
    const before = scalar("SELECT count(*) FROM public.intel_claims");
    assert.equal(run(), 1);
    assert.deepEqual(claims(here), PROMOTED);
    assert.equal(scalar("SELECT count(*) FROM public.intel_claims"), String(Number(before) + 1));
  });

  it("keeps the other conditions of 2174", () => {
    const refused = { expired: place(), restricted: place(), blocked: place(), removed: place(), aggregate: place() };
    report({ by: consenting, place: refused.expired, ago: 50, expiresInMinutes: -5 });
    for (const moderation of ["restricted", "blocked", "removed"] as const) report({ by: consenting, place: refused[moderation], moderation });
    report({ by: consenting, place: refused.aggregate, type: "experience.next_move" });
    const [contested, zones] = [place(), place()];
    report({ by: consenting, place: contested, level: "quiet", ago: 20 });
    report({ by: another, place: contested, level: "busy", ago: 10 });
    report({ by: neverAsked, place: contested, level: "packed", ago: 2 });
    report({ by: consenting, place: zones, zone: "terrace" });
    report({ by: consenting, place: zones });
    run();
    for (const [why, at] of Object.entries(refused)) assert.deepEqual(claims(at), [], why);
    assert.deepEqual(claims(contested), PROMOTED, "one claim, from the newest report of somebody who consents");
    assert.deepEqual(claims(zones), [...PROMOTED, ...PROMOTED], "one for the place and one for its zone");
    report({ by: another, place: contested, level: "quiet", ago: 1 });
    run();
    assert.deepEqual(claims(contested), PROMOTED, "a live claim is not joined by a second one");
  });

  it("the server's own pass promotes and records it", async () => {
    const here = place();
    report({ by: consenting, place: here });
    const engine: BridgeEngine = {
      query: async (sql) => (await pool.query(sql)).rows,
      async request(statements, role, claimsOf) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claimsOf))}, true)`);
          let out: pg.QueryResult | undefined;
          for (const one of statements) out = await c.query(one);
          await c.query("COMMIT");
          const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof v === "string" ? v : JSON.stringify(v ?? null);
        } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
    };
    const { client } = makeBridge(engine, { url: "https://intel-promotion.invalid", tokens: () => ({}) });
    const pass = await runIntelPromotionPass({ client });
    assert.deepEqual([pass.skipped, pass.reason, pass.promoted], [false, null, 1]);
    assert.deepEqual(claims(here), PROMOTED);
    const recorded = rows<{ who: string | null; actor_id: string | null }>(`SELECT payload->'intel'->>'actor_id' AS who, actor_id FROM public.canonical_events WHERE verb = 'intel.observation.recorded' AND subject_id = '${here}'`);
    assert.deepEqual(recorded.map((e) => [e.who === consenting, e.who !== null, e.actor_id]), [[false, true, null]], "the event names the weekly id, never the account");
  });

  it("the report before it counts what the next run promotes, and changes nothing", () => {
    const [one, two] = [place(), place()];
    for (const by of [consenting, another, neverAsked]) report({ by, place: one, type: "music.current" });
    report({ by: consenting, place: two, type: "music.current" });
    report({ by: withdrew, place: place(), type: "music.current" });
    const counted = () => rows<Record<string, unknown>>(REPORT.replace(/;\s*$/, "")).filter((r) => r["claim_type"] === "music.current").map((r) => [r["reports"], r["consented"], r["claims"]]);
    const before = scalar("SELECT count(*) FROM public.intel_claims");
    assert.deepEqual(counted(), [[5, 3, 2]]);
    assert.equal(scalar("SELECT count(*) FROM public.intel_claims"), before);
    run();
    assert.equal(claims(one).length + claims(two).length, 2);
    assert.deepEqual(counted(), [[1, 0, 0]], "what is left waits for a consent that is not there");
  });

  it("more people than 3310 answers for at once do not stop the run", () => {
    const PEOPLE = 5_200, here = place(), at = `(SELECT id FROM public.places WHERE name = 'Crowd ' || n)`;
    exec(`SET session_replication_role = replica;
      INSERT INTO public.intel_contribution_consent (user_id, enabled, consent_version, consented_at) SELECT md5('p' || n)::uuid, true, 'intel_contributions_v1', now() FROM generate_series(1, ${PEOPLE}) n;
      INSERT INTO public.places (id, name, normalized_name) SELECT gen_random_uuid(), 'Crowd ' || n, 'crowd' FROM generate_series(1, 40) n;
      INSERT INTO public.intel_observations (actor_id, subject_kind, subject_id, claim_type, value, source_class, capture_surface, observed_at, expires_at, idempotency_key)
        SELECT public.intel_contributor_token(md5('p' || m)::uuid), 'experience', ${at}, 'crowd.level', '{"level":"busy"}', 'firsthand_unverified', 'quick_signal', now(), now() + interval '40 minutes', 'crowd-' || m
        FROM (SELECT m, m % 40 + 1 AS n FROM generate_series(1, ${PEOPLE}) m) q;`, { timeoutMs: 120_000 });
    assert.match(psql("SELECT public.intel_consented_contributor_tokens(array_agg(DISTINCT actor_id)) FROM public.intel_observations").stderr, /exceeds the cap of 5000/);
    report({ by: consenting, place: here });
    assert.equal(run(), 41);
    assert.equal(scalar("SELECT count(*) FROM public.intel_claims c JOIN public.places p ON p.id = c.subject_id WHERE p.name LIKE 'Crowd %' AND c.status = 'active'"), "40");
    assert.deepEqual(claims(here), PROMOTED);
  });

  it("applies twice, keeps its rights, goes back to 2174 exactly, and overwrites nobody else's change", () => {
    exec(APPLY);
    const repaired = installed();
    exec(APPLY);
    assert.equal(installed(), repaired);
    const may = (role: string) => scalar(`SELECT has_function_privilege('${role}', '${FUNCTION}', 'EXECUTE')`);
    assert.deepEqual(["service_role", "authenticated", "anon"].map(may), ["t", "f", "f"]);
    const kept = scalar("SELECT count(*) FROM public.intel_claims");
    exec(UNDO);
    exec(UNDO);
    const sql2174 = readFileSync(new URL("../../migrations/2174_intel_system_claim_promotion.sql", import.meta.url), "utf8");
    assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE oid = '${FUNCTION}'::regprocedure AND prosrc = ${lit(/AS \$\$([\s\S]*?)\$\$;\n\nREVOKE/.exec(sql2174)![1]!)}`), "1", "2174's own text");
    assert.deepEqual(["service_role", "authenticated", "anon"].map(may), ["t", "f", "f"]);
    assert.equal(scalar("SELECT count(*) FROM public.intel_claims"), kept, "claims stay");
    exec(`CREATE OR REPLACE FUNCTION public.system_promote_admissible_intel_claims(p_now timestamptz DEFAULT now()) RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = '' AS 'SELECT 7::bigint'`);
    const theirs = installed();
    for (const sql of [APPLY, UNDO]) assert.match(psql(sql).stderr, /the installed function is neither the one of 2174 nor/);
    assert.equal(installed(), theirs);
  });
});
