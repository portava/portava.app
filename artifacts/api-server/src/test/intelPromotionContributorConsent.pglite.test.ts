/**
 * 4424: a report of a consenting person becomes an active claim although intel_observations.actor_id holds a
 * contributor token (3002) and not the account id, and a report without consent does not.
 *
 * intelSqlFunctionContracts.test.ts reads the function as text and stayed green while the function promoted nothing.
 * Here the migrations themselves run on PGlite, 3002's trigger replaces the account ids, the function is called as
 * service_role as the scheduler does, and what is asserted is what stands in intel_claims afterwards.
 *
 * Proof that these tests can fail: the first test runs the same reports through 2174's function and finds no claim, and
 * "each part of the repair is needed" takes the guards out one by one and finds the claim that should not be there, or
 * misses the one that should.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const migration = (file: string) => readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8");
const REPAIR = migration("4424_intel_promotion_contributor_consent.sql");
const ROLLBACK = readFileSync(
  new URL("../../../../db/rollback/2026-12-26-4424-intel-promotion-contributor-consent-rollback.sql", import.meta.url), "utf8");

const FIRST_RUN_COUNT = readFileSync(
  new URL("../../../../docs/qualification/intel-promotion-consent/first-run-count.sql", import.meta.url), "utf8");

// Every file that shapes the tables, triggers and functions used here, in the order the applier runs them.
const BEFORE_3002 = [
  "2120_canonical_events.sql", "2122_freshness_policies.sql", "2123_canonical_event_families.sql",
  "2128_intel_contracts_seed.sql", "2130_intel_storage.sql", "2134_intel_stmt_triggers_dropped_before_campaign.sql",
  "2167_intel_mission_candidates.sql", "2171_intel_observations_independent_group.sql",
  "2172_intel_contribution_consent.sql", "2174_intel_system_claim_promotion.sql",
  "2274_intel_claim_observation_model.sql", "2276_intel_presence_verification.sql",
  "2277_intel_outcomes_attribution.sql", "2278_intel_scoped_trust.sql",
  "2292_intel_stmt_trigger_removal_ig_campaign.sql",
];
const TOKENS = [
  "3002_intel_contribution_identity.sql", "3003_intel_identity_bridges.sql", "3310_intel_consent_contributor_bridge.sql",
];

// The Supabase surface and the three tables from outside this family that those files name.
const SURROUNDINGS = `
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
  CREATE TABLE public.profiles (id uuid PRIMARY KEY);
  CREATE TABLE public.places (id uuid PRIMARY KEY);
  CREATE TABLE public.feature_flags (flag text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false, description text);`;

const person = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const place = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CONSENTS = person(1);
const ALSO_CONSENTS = person(2);
const NEVER_ASKED = person(3);
const WITHDREW = person(4);
const SWITCHED_OFF = person(5);

async function open(files: string[]): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SURROUNDINGS);
  for (const file of files) await db.exec(migration(file));
  await db.exec(`
    INSERT INTO public.profiles SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid FROM generate_series(1, 9) n;
    INSERT INTO public.places SELECT ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid FROM generate_series(1, 20) n;
    INSERT INTO public.intel_contribution_consent (user_id, enabled, consent_version, consented_at, withdrawn_at) VALUES
      ('${CONSENTS}', true, 'v1', now() - interval '60 days', NULL),
      ('${ALSO_CONSENTS}', true, 'v1', now() - interval '60 days', NULL),
      ('${WITHDREW}', true, 'v1', now() - interval '60 days', now() - interval '1 day'),
      ('${SWITCHED_OFF}', false, 'v1', now() - interval '60 days', NULL);`);
  return db;
}

interface Report {
  by: string;
  place: number | null;
  zone?: string;
  type?: string;
  value?: unknown;
  moderation?: string;
  /** SQL intervals relative to now. */
  observedAgo?: string;
  expiresIn?: string | null;
  /** How the row came to be stored. "trigger": 3002's trigger as it runs today. */
  stored?: "trigger" | "last week" | "before 3002";
}

let key = 0;
/** Stores one report and returns the contributor id that the row carries. */
async function report(db: PGlite, r: Report): Promise<string> {
  const stored = r.stored ?? "trigger";
  const insert = async () => (await db.query<{ actor_id: string }>(
    `INSERT INTO public.intel_observations (actor_id, subject_kind, subject_id, zone_id, claim_type, value, source_class,
       capture_surface, moderation_state, observed_at, received_at, expires_at, idempotency_key)
     VALUES (${stored === "last week" ? "public.intel_contributor_token($1::uuid, now() - interval '7 days')" : "$1::uuid"},
       $2, $3::uuid, $4, $5, $6::jsonb, 'firsthand_unverified', 'quick_signal', $7,
       now() - $8::interval, now() - $8::interval, now() + $9::interval, $10)
     RETURNING actor_id`,
    [r.by, r.place === null ? "unknown" : "experience", r.place === null ? null : place(r.place), r.zone ?? null,
      r.type ?? "access.dress", JSON.stringify(r.value ?? { code: "casual" }), r.moderation ?? "allowed",
      r.observedAgo ?? "1 minute", r.expiresIn === undefined ? "10 days" : r.expiresIn, `report-${++key}`],
  )).rows[0]!.actor_id;
  if (stored === "trigger") return insert();
  // The trigger only knows this week. A row of another week is stored as the trigger stored it then.
  await db.exec("ALTER TABLE public.intel_observations DISABLE TRIGGER intel_observations_contributor_token");
  try { return await insert(); } finally {
    await db.exec("ALTER TABLE public.intel_observations ENABLE TRIGGER intel_observations_contributor_token");
  }
}

/** One pass of the scheduler: the call as service_role. */
async function promote(db: PGlite): Promise<number> {
  await db.exec("SET ROLE service_role");
  try {
    return Number((await db.query<{ n: unknown }>("SELECT public.system_promote_admissible_intel_claims() AS n")).rows[0]!.n);
  } finally {
    // In a transaction that the call broke, this is refused and the rollback puts the role back.
    await db.exec("RESET ROLE").catch(() => undefined);
  }
}

/** What stands in intel_claims, one line per live claim. */
async function liveClaims(db: PGlite): Promise<string[]> {
  return (await db.query<{ line: string }>(`
    SELECT right(subject_id::text, 2)::int || coalesce('/' || zone_id, '') || ' ' || claim_type || ' ' || promotion_source AS line
      FROM public.intel_claims WHERE status = 'active' ORDER BY subject_id, zone_id NULLS FIRST, claim_type`)).rows.map((r) => r.line);
}

const EMPTY = `
  SELECT set_config('portava.erasure_in_progress', 'on', false);
  DELETE FROM public.intel_claims; DELETE FROM public.intel_observations;
  SELECT set_config('portava.erasure_in_progress', 'off', false);`;

/** The five kinds of contributor side by side, each about a place of their own. */
async function everybodyReports(db: PGlite): Promise<void> {
  await report(db, { by: CONSENTS, place: 1 });
  await report(db, { by: CONSENTS, place: 2, stored: "last week", observedAgo: "7 days" });
  await report(db, { by: NEVER_ASKED, place: 3 });
  await report(db, { by: NEVER_ASKED, place: 4, stored: "last week", observedAgo: "7 days" });
  await report(db, { by: WITHDREW, place: 5 });
  await report(db, { by: WITHDREW, place: 6, stored: "last week", observedAgo: "7 days" });
  await report(db, { by: SWITCHED_OFF, place: 7 });
}

describe("4424 — reports stored under a weekly contributor id", () => {
  let db: PGlite;
  before(async () => { db = await open([...BEFORE_3002, ...TOKENS]); await db.exec(REPAIR); });
  beforeEach(async () => { await db.exec(EMPTY); });
  after(async () => { await db.close(); });

  it("without the repair, nobody's report becomes a claim", async () => {
    const unrepaired = await open([...BEFORE_3002, ...TOKENS]);
    try {
      await everybodyReports(unrepaired);
      assert.equal(await promote(unrepaired), 0);
      assert.deepEqual(await liveClaims(unrepaired), []);
      // It does promote a report that is stored under the account id, so the weekly ids are what stops it.
      await report(unrepaired, { by: CONSENTS, place: 8, stored: "before 3002" });
      assert.equal(await promote(unrepaired), 1);
      assert.deepEqual(await liveClaims(unrepaired), ["8 access.dress system"]);
      // The same database with the repair: the reports that were passed over are taken now.
      await unrepaired.exec(REPAIR);
      assert.equal(await promote(unrepaired), 2);
      assert.deepEqual(await liveClaims(unrepaired), ["1 access.dress system", "2 access.dress system", "8 access.dress system"]);
    } finally { await unrepaired.close(); }
  });

  it("promotes this week's and last week's reports of a consenting person, and nobody else's", async () => {
    await everybodyReports(db);
    assert.equal(await promote(db), 2);
    assert.deepEqual(await liveClaims(db), ["1 access.dress system", "2 access.dress system"]);
  });

  it("really had a different id for last week, and never the account id", async () => {
    const now = await report(db, { by: CONSENTS, place: 1 });
    const lastWeek = await report(db, { by: CONSENTS, place: 2, stored: "last week" });
    assert.equal(new Set([now, lastWeek, CONSENTS]).size, 3);
  });

  it("agrees with 3310's bridge on who consents", async () => {
    await everybodyReports(db);
    await promote(db);
    const { rows } = await db.query<{ bridge: string[]; claimed: string[] }>(`
      SELECT (SELECT array_agg(o.subject_id::text ORDER BY o.subject_id) FROM public.intel_observations o
               WHERE o.actor_id = ANY (public.intel_consented_contributor_tokens(ARRAY(SELECT actor_id FROM public.intel_observations)))) AS bridge,
             (SELECT array_agg(c.subject_id::text ORDER BY c.subject_id) FROM public.intel_claims c) AS claimed`);
    assert.deepEqual(rows[0]!.bridge, [place(1), place(2)]);
    assert.deepEqual(rows[0]!.claimed, rows[0]!.bridge);
  });

  it("still recognises an account id, consenting or not", async () => {
    assert.equal(await report(db, { by: CONSENTS, place: 1, stored: "before 3002" }), CONSENTS);
    await report(db, { by: WITHDREW, place: 2, stored: "before 3002" });
    await report(db, { by: NEVER_ASKED, place: 3, stored: "before 3002" });
    assert.equal(await promote(db), 1);
    assert.deepEqual(await liveClaims(db), ["1 access.dress system"]);
  });

  it("follows consent as it is now: withdrawing stops the next pass, consenting again resumes it", async () => {
    const consent = (enabled: boolean) => db.query(
      `UPDATE public.intel_contribution_consent SET enabled = $2, withdrawn_at = CASE WHEN $2 THEN NULL ELSE now() END WHERE user_id = $1`,
      [ALSO_CONSENTS, enabled]);
    await report(db, { by: ALSO_CONSENTS, place: 1 });
    await consent(false);
    assert.equal(await promote(db), 0);
    assert.deepEqual(await liveClaims(db), []);
    await consent(true);
    assert.equal(await promote(db), 1);
    assert.deepEqual(await liveClaims(db), ["1 access.dress system"]);
  });

  it("keeps the rules of 2174 on moderation, freshness and next_move", async () => {
    const states = ["pending", "allowed", "restricted", "blocked", "removed"];
    for (const [i, moderation] of states.entries()) await report(db, { by: CONSENTS, place: i + 1, moderation });
    await report(db, { by: CONSENTS, place: 6, observedAgo: "2 hours", expiresIn: "-1 minute" });
    await report(db, { by: CONSENTS, place: 7, expiresIn: null });
    await report(db, { by: CONSENTS, place: 8, type: "experience.next_move" });
    assert.equal(await promote(db), 2);
    assert.deepEqual(await liveClaims(db), ["1 access.dress system", "2 access.dress system"]);
  });

  it("keeps one live claim per place, zone and type, from the newest report", async () => {
    await report(db, { by: CONSENTS, place: 1, value: { code: "older" }, observedAgo: "2 days", stored: "last week" });
    await report(db, { by: ALSO_CONSENTS, place: 1, value: { code: "newer" }, observedAgo: "1 hour" });
    await report(db, { by: CONSENTS, place: 1, zone: "bar" });
    await report(db, { by: CONSENTS, place: 1, type: "price.cover", value: { amount: 10 } });
    assert.equal(await promote(db), 3);
    const expected = ["1 access.dress system", "1 price.cover system", "1/bar access.dress system"];
    assert.deepEqual(await liveClaims(db), expected);
    const value = async () => (await db.query<{ code: string }>(
      "SELECT value->>'code' AS code FROM public.intel_claims WHERE claim_type = 'access.dress' AND zone_id IS NULL")).rows;
    assert.deepEqual(await value(), [{ code: "newer" }]);
    // A later report joins the claim that stands. It makes no second one and does not change it.
    await report(db, { by: ALSO_CONSENTS, place: 1, value: { code: "newest" }, observedAgo: "0 minutes" });
    assert.equal(await promote(db), 0);
    assert.deepEqual(await liveClaims(db), expected);
    assert.deepEqual(await value(), [{ code: "newer" }]);
  });

  it("passes over a report without a place and still promotes the others", async () => {
    await report(db, { by: CONSENTS, place: null, zone: "zone-1" });
    await report(db, { by: CONSENTS, place: 1 });
    assert.equal(await promote(db), 1);
    assert.deepEqual(await liveClaims(db), ["1 access.dress system"]);
  });

  it("takes a backlog of more than 5000 contributors in one pass", async () => {
    const many = 5001;
    await db.exec("BEGIN");
    try {
      await db.exec(`
        INSERT INTO public.profiles SELECT ('20000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid FROM generate_series(1, ${many}) n;
        INSERT INTO public.intel_contribution_consent (user_id, enabled, consent_version, consented_at)
          SELECT id, true, 'v1', now() FROM public.profiles WHERE id::text LIKE '20000000-%';
        INSERT INTO public.intel_observations (actor_id, subject_kind, subject_id, zone_id, claim_type, value, source_class,
            capture_surface, moderation_state, observed_at, expires_at, idempotency_key)
          SELECT id, 'experience', '${place(1)}', id::text, 'access.dress', '{}', 'firsthand_unverified',
            'quick_signal', 'allowed', now(), now() + interval '10 days', 'backlog' FROM public.profiles WHERE id::text LIKE '20000000-%';`);
      assert.equal(await promote(db), many);
      assert.equal((await db.query<{ n: number }>(
        "SELECT count(DISTINCT zone_id)::int AS n FROM public.intel_claims WHERE status = 'active'")).rows[0]!.n, many);
      // Asking 3310 about the same contributors in one call is refused, so the function must not do that.
      await assert.rejects(
        db.query("SELECT public.intel_consented_contributor_tokens(ARRAY(SELECT actor_id FROM public.intel_observations))"),
        /exceeds the cap of 5000/);
    } finally { await db.exec("ROLLBACK"); }
  });

  it("takes in its first pass exactly what the owner's count said beforehand", async () => {
    await everybodyReports(db);
    await report(db, { by: ALSO_CONSENTS, place: 1 });
    await report(db, { by: CONSENTS, place: 9, stored: "before 3002" });
    await report(db, { by: CONSENTS, place: null, zone: "zone-1" });
    await report(db, { by: CONSENTS, place: 10, moderation: "blocked" });
    await report(db, { by: CONSENTS, place: 11, observedAgo: "2 hours", expiresIn: "-1 minute" });
    await report(db, { by: CONSENTS, place: 12, type: "experience.next_move" });
    const count = async () => (await db.exec(FIRST_RUN_COUNT)).flatMap((r) => r.rows)
      .map(({ reports, new_claims }) => ({ reports: Number(reports), new_claims: Number(new_claims) }));
    assert.deepEqual(await count(), [{ reports: 4, new_claims: 3 }]);
    assert.deepEqual(await liveClaims(db), [], "counting changes nothing");
    assert.equal(await promote(db), 3);
    assert.deepEqual(await count(), [{ reports: 0, new_claims: 0 }]);
  });

  it("leaves no account id or contributor id in the claim, and the peppers stay closed", async () => {
    const token = await report(db, { by: CONSENTS, place: 1 });
    await promote(db);
    const { rows } = await db.query<{ row: string }>("SELECT to_jsonb(c)::text AS row FROM public.intel_claims c");
    assert.equal(rows.length, 1);
    assert.ok(!rows[0]!.row.includes(CONSENTS) && !rows[0]!.row.includes(token), rows[0]!.row);
    for (const role of ["service_role", "authenticated", "anon"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await assert.rejects(db.query("SELECT pepper FROM public.intel_contributor_pepper"), /permission denied/);
        if (role !== "service_role") {
          await assert.rejects(db.query("SELECT public.system_promote_admissible_intel_claims()"), /permission denied/);
        }
      } finally { await db.exec("RESET ROLE"); }
    }
  });

  it("each part of the repair is needed: taking it out changes what stands in intel_claims", async () => {
    const start = REPAIR.indexOf("CREATE OR REPLACE FUNCTION public.system_promote_admissible_intel_claims");
    const definition = REPAIR.slice(start, REPAIR.indexOf("\n$$;", start) + 4);
    const without = async (part: string, instead: string, check: () => Promise<void>) => {
      assert.equal(definition.split(part).length, 2, `not exactly once in 4424: ${part}`);
      await db.exec("BEGIN");
      try { await db.exec(definition.replace(part, instead)); await check(); }
      finally { await db.exec("ROLLBACK"); }
    };
    const promoted = async (reports: () => Promise<unknown>) => {
      await reports();
      await promote(db);
      return (await liveClaims(db)).map((line) => Number(line.split(" ")[0]));
    };
    const everybody = () => promoted(() => everybodyReports(db));
    const one = (r: Partial<Report>) => promoted(() => report(db, { by: CONSENTS, place: 1, ...r }));
    // Consent: who counts, and under which id.
    await without("c.enabled = true", "true", async () => assert.deepEqual(await everybody(), [1, 2, 7]));
    await without("AND c.withdrawn_at IS NULL", "", async () => assert.deepEqual(await everybody(), [1, 2, 5, 6]));
    await without("FROM public.intel_contributor_pepper p ", "FROM (SELECT * FROM public.intel_contributor_pepper ORDER BY epoch DESC LIMIT 1) p ",
      async () => assert.deepEqual(await everybody(), [1], "only this week's id is known"));
    await without("SELECT c.user_id AS contributor_id ", "SELECT NULL::uuid AS contributor_id ",
      async () => assert.deepEqual(await one({ stored: "before 3002" }), [], "only weekly ids are known"));
    // The rules of 2174.
    await without("o.moderation_state IN ('pending', 'allowed')", "true",
      async () => assert.deepEqual(await one({ moderation: "blocked" }), [1]));
    await without("AND o.expires_at IS NOT NULL AND o.expires_at > p_now", "",
      async () => assert.deepEqual(await one({ observedAgo: "2 hours", expiresIn: "-1 minute" }), [1]));
    await without("AND o.claim_type <> 'experience.next_move'", "",
      async () => assert.deepEqual(await one({ type: "experience.next_move" }), [1]));
    // A report without a place stops the whole pass.
    await without("AND o.subject_id IS NOT NULL", "", async () => {
      await report(db, { by: CONSENTS, place: null, zone: "zone-1" });
      await assert.rejects(promote(db), /null value in column "subject_id"/);
    });
  });
});

describe("4424 — applying it and taking it back", () => {
  const FUNCTION = "public.system_promote_admissible_intel_claims(timestamptz)";
  let db: PGlite;
  before(async () => { db = await open(BEFORE_3002); });
  after(async () => { await db.close(); });

  const installed = async () => (await db.query(
    `SELECT prosrc, prosecdef, proconfig, proacl::text AS acl, pg_get_function_arguments(oid) AS args,
            obj_description(oid, 'pg_proc') AS comment FROM pg_proc WHERE oid = to_regprocedure('${FUNCTION}')`)).rows;
  const refuses = async (sql: string, message: RegExp) => {
    const prior = await installed();
    await assert.rejects(db.exec(sql), message);
    await db.exec("ROLLBACK");
    assert.deepEqual(await installed(), prior);
  };
  /** The migration with a change made inside its own transaction, right before the postconditions run. */
  const beforePostconditions = (change: string) => REPAIR.replace("DO $post$", () => `${change};\nDO $post$`);

  it("refuses a database without 3002", async () => {
    await refuses(REPAIR, /PRECONDITION FAILED \(4424\): the contributor tokens of 3002/);
    for (const file of TOKENS) await db.exec(migration(file));
  });

  it("refuses to replace a function that is not the one of 2174", async () => {
    await refuses(REPAIR.replace("BEGIN;", () =>
      `BEGIN; CREATE OR REPLACE FUNCTION public.system_promote_admissible_intel_claims(p_now timestamptz DEFAULT now())
       RETURNS bigint LANGUAGE sql AS $f$ SELECT 0::bigint $f$;`), /is not the function of 2174/);
    await refuses(REPAIR.replace("BEGIN;", () => `BEGIN; DROP FUNCTION ${FUNCTION};`), /is not the function of 2174 \(found none\)/);
  });

  it("refuses its own result when a right, the owner or the definition is wrong", async () => {
    for (const [change, message] of [
      [`GRANT EXECUTE ON FUNCTION ${FUNCTION} TO authenticated`, /EXECUTE must be held by service_role/],
      [`GRANT EXECUTE ON FUNCTION ${FUNCTION} TO PUBLIC`, /EXECUTE must be held by service_role/],
      [`REVOKE EXECUTE ON FUNCTION ${FUNCTION} FROM service_role`, /EXECUTE must be held by service_role/],
      ["GRANT SELECT ON public.intel_contributor_pepper TO service_role", /somebody holds a privilege on intel_contributor_pepper/],
      [`ALTER FUNCTION ${FUNCTION} SECURITY INVOKER`, /not SECURITY DEFINER with an empty search_path/],
      [`ALTER FUNCTION ${FUNCTION} SET search_path = public`, /not SECURITY DEFINER with an empty search_path/],
      [`CREATE ROLE other_owner; GRANT CREATE ON SCHEMA public TO other_owner; ALTER FUNCTION ${FUNCTION} OWNER TO other_owner`,
        /the owner of the function cannot read the peppers/],
    ] as const) await refuses(beforePostconditions(change), message);
  });

  it("applies over 2174 with or without its comments, twice, and the rollback puts 2174 back", async () => {
    const original = await installed();
    await db.exec(REPAIR);
    const repaired = await installed();
    assert.notDeepEqual(repaired, original);
    await db.exec(REPAIR);
    assert.deepEqual(await installed(), repaired);

    await db.exec("CREATE TABLE public.schema_migration_ledger (filename text PRIMARY KEY)");
    await db.exec("INSERT INTO public.schema_migration_ledger VALUES ('4424_intel_promotion_contributor_consent.sql'), ('other.sql')");
    await db.exec(ROLLBACK);
    assert.deepEqual(await installed(), original);
    assert.deepEqual((await db.query("SELECT filename FROM public.schema_migration_ledger")).rows, [{ filename: "other.sql" }]);

    // portava-ci holds 2174's statements without its comments.
    const source = migration("2174_intel_system_claim_promotion.sql");
    const start = source.indexOf("CREATE OR REPLACE FUNCTION");
    await db.exec(source.slice(start, source.indexOf("\n$$;", start) + 4).replace(/ *--[^\n]*/g, ""));
    assert.notDeepEqual(await installed(), original);
    await db.exec(REPAIR);
    assert.deepEqual(await installed(), repaired);
  });
});
