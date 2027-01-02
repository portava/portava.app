/**
 * Static schema-reference contract — `check:schema-references`.
 *
 * THE RECURRENCE THIS EXISTS FOR
 * ------------------------------
 * `places.country` — the table has `country_code` and has never had `country` —
 * broke place identity on every media projection, silently, because PostgREST
 * fails the WHOLE read on an unknown select-list column (PGRST100) and the read
 * sat in a best-effort catch. It was found, documented as the founding example
 * in `silentSchemaErrorCatches.test.ts`, fixed, AND THEN RECURRED in
 * `MediaProjectionService.ts`, reaching `main`.
 *
 * TWO INDEPENDENT DEFENCES, DELIBERATELY NOT MERGED
 * -------------------------------------------------
 *   wrong schema reference        -> THIS contract catches the CAUSE
 *   schema error swallowed by a
 *     best-effort catch           -> silentSchemaErrorCatches catches the
 *                                    MECHANISM that hides it
 *
 * Either alone leaves a hole. A correct reference inside a silent catch is
 * fine today and lethal after the next rename; a wrong reference that throws
 * loudly is caught in minutes. The pair is the point, and neither test should
 * be folded into the other.
 *
 * WHY THIS ONE IS STATIC
 * ----------------------
 * The repo already had a check that catches this class — `check:write-path-columns`
 * — but it diffs against the LIVE database, so it runs only where credentials
 * exist, on a lane that was evicting 64 of every 100 runs and leaving 45% of
 * commits with no verdict. `places.country` walked through that gap. A wrong
 * column name is a fact about the REPOSITORY, decidable with no network, so the
 * static half runs everywhere and cannot be starved.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCanonicalSchema,
  parseCreateTableColumns,
  splitStatements,
  isModelled,
  type CanonicalSchema,
} from "../scripts/lib/canonicalSchema.js";
import { findUndeclaredReferences } from "../scripts/checkSchemaReferences.js";
import { extractSchemaReferences } from "../scripts/lib/schemaReferenceExtract.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const API_ROOT = resolve(__dir, "../..");
const BASELINE = resolve(API_ROOT, "baseline/20260819_baseline_structure.sql");
const MIGRATIONS = [resolve(API_ROOT, "migrations"), resolve(API_ROOT, "src/migrations")];

let cached: CanonicalSchema | null = null;
const schema = () => (cached ??= buildCanonicalSchema(BASELINE, MIGRATIONS));

/**
 * Is (table, column) something the finder would actually judge — i.e. the table
 * is modelled and the column really is declared on it? Used to pick a probe site
 * whose ONLY reason to be reported is the doctoring below.
 */
function isModelledForProbe(s: CanonicalSchema, table: string, column: string): boolean {
  if (s.unmodelled.has(table)) return false;
  return s.columns.get(table)?.has(column) ?? false;
}

/**
 * A copy of the schema with exactly one real column removed.
 *
 * This is what lets the coverage probe be a POSITIVE CONTROL without the
 * codebase containing a dead reference: the site is real and currently correct,
 * so the only thing that can make it report is the finder still judging that
 * tree. The original is not mutated — `cached` is shared by every test in this
 * file, and mutating it would silently corrupt the rest of them.
 */
function withColumnRemoved(s: CanonicalSchema, table: string, column: string): CanonicalSchema {
  const columns = new Map(s.columns);
  const cols = new Set(columns.get(table) ?? []);
  cols.delete(column);
  columns.set(table, cols);
  return { ...s, columns };
}


describe("canonical schema — the model the static check judges against", () => {
  it("models a plausible number of tables", () => {
    // A parse that silently collapsed would make every reference "unmodelled"
    // and the check vacuous.
    assert.ok(schema().columns.size > 300,
      `only ${schema().columns.size} tables modelled — the parse broke`);
  });

  it("knows the columns that actually exist", () => {
    for (const [t, c] of [
      ["places", "country_code"],
      ["profiles", "current_city"],
      ["hidden_gems", "save_count"],
      ["trips", "status"],
      // Added by a MULTI-column ALTER TABLE — the shape a windowed regex missed,
      // reporting five real columns as undeclared until parsing became
      // statement-scoped.
      ["user_deletion_requests", "worker_version"],
      ["user_deletion_requests", "tombstoned_counts"],
    ] as const) {
      assert.ok(isModelled(schema(), t), `${t} is not modelled`);
      assert.ok(schema().columns.get(t)!.has(c), `${t}.${c} should be declared by the repo`);
    }
  });

  it("does NOT know the columns that never existed", () => {
    for (const [t, c] of [
      ["places", "country"],                    // the founding defect
      ["profiles", "current_country"],          // lives on compass_user_profiles
      ["hidden_gems", "confirmation_count"],    // exists on no table at all
      ["hidden_gems", "days_since_last_confirmation"],
    ] as const) {
      assert.ok(isModelled(schema(), t), `${t} must be modelled for this to mean anything`);
      assert.ok(!schema().columns.get(t)!.has(c),
        `${t}.${c} is declared by the model but exists nowhere — the model is too permissive`);
    }
  });

  it("parses multi-column ALTER TABLE statements completely", () => {
    const stmts = splitStatements(`
      ALTER TABLE public.t
        ADD COLUMN IF NOT EXISTS a text,
        ADD COLUMN IF NOT EXISTS b jsonb NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS c text;
    `);
    const alter = stmts.find((x) => /ALTER TABLE/.test(x))!;
    const found = [...alter.matchAll(/ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi)]
      .map((m) => m[1]);
    assert.deepEqual(found, ["a", "b", "c"],
      "a multi-column ALTER must yield every column, not just the first");
  });

  it("keeps $$ bodies intact when splitting statements", () => {
    const stmts = splitStatements(`SELECT 1; DO $$ BEGIN a; b; END $$; SELECT 2;`);
    assert.equal(stmts.length, 3, `expected 3 statements, got ${stmts.length}`);
    assert.match(stmts[1]!, /BEGIN a; b; END/, "the $$ body was split apart");
  });

  it("keeps NAMED $tag$ bodies intact too — the case that shredded every DO block", () => {
    // Postgres accepts any `$tag$`, and this repo's migrations use named tags
    // throughout ($mig$, $base$, $post$, $body$). The splitter understood only
    // `$$`, so every one of those blocks was cut at each `;` INSIDE it and each
    // fragment was handed to callers as a top-level statement. That is how
    // checkSecurityDefinerOracles came to report `trip_proposal_tally` —
    // called twice by the kernel branches migration 2775 installs — as
    // referenced by nothing at all, and demand it be dropped.
    const stmts = splitStatements(`SELECT 1; DO $mig$ BEGIN a; b; END $mig$; SELECT 2;`);
    assert.equal(stmts.length, 3, `expected 3 statements, got ${stmts.length}`);
    assert.match(stmts[1]!, /BEGIN a; b; END/, "the $mig$ body was split apart");
  });

  it("a named tag does not terminate on a DIFFERENT tag", () => {
    // $inner$ must not close $outer$, or a nested block would end the outer one
    // early and leak its tail into the next statement.
    const stmts = splitStatements(`DO $outer$ x; $inner$ y; $inner$ z; $outer$; SELECT 9;`);
    assert.equal(stmts.length, 2, `expected 2 statements, got ${stmts.length}`);
    assert.match(stmts[0]!, /x; \$inner\$ y; \$inner\$ z;/);
    assert.match(stmts[1]!, /SELECT 9/);
  });

  it("an UNTERMINATED dollar body consumes to EOF rather than splitting", () => {
    // The alternative — falling back to `;` splitting — would emit fragments of
    // a body as if they were statements, which is exactly the failure above.
    const stmts = splitStatements(`SELECT 1; DO $x$ a; b;`);
    assert.equal(stmts.length, 2);
    assert.match(stmts[1]!, /\$x\$ a; b;/);
  });

  it("a bare `$` that is not a dollar quote still splits normally", () => {
    // `$1` in a parameterised statement, or `$` in a string, must not be
    // mistaken for an opening tag and swallow the rest of the file.
    const stmts = splitStatements(`SELECT $1; SELECT 2;`);
    assert.equal(stmts.length, 2, `expected 2 statements, got ${stmts.length}`);
  });

  it("reads columns out of a CREATE TABLE body without mistaking constraints for columns", () => {
    const cols = parseCreateTableColumns(
      `id uuid NOT NULL, name text, CONSTRAINT pk PRIMARY KEY (id), PRIMARY KEY (id)`,
    );
    assert.deepEqual([...cols!].sort(), ["id", "name"]);
  });
});

describe("static schema-reference check — catches the recurrence", () => {
  const fixture: CanonicalSchema = {
    computedFields: new Map(),
    columns: new Map([["places", new Set(["id", "name", "city", "country_code", "neighborhood"])]]),
    unmodelled: new Set(),
    sources: { baseline: "fixture", migrationFiles: 0 },
  };

  it("recognizes the Gem row function only on hidden_gems and only for reads", () => {
    const column = "roam_gem_place_key";
    const site = { file: "gem.ts", line: 1, columns: [column], method: "select", table: "hidden_gems" };
    assert.deepEqual(findUndeclaredReferences(schema(), [site], new Set()), []);
    assert.equal(findUndeclaredReferences(schema(), [{ ...site, table: "places" }], new Set()).length, 1);
    assert.equal(findUndeclaredReferences(schema(), [{ ...site, method: "update" }], new Set()).length, 1);
    assert.equal(schema().computedFields.get("hidden_gems")?.has("roam_gem_link_uuid"), false);
  });

  it("tracks row-function overloads and drops by relation", (t) => {
    const dir = mkdtempSync(resolve(tmpdir(), "row-fields-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const baseline = resolve(dir, "baseline.sql");
    writeFileSync(baseline, `
      CREATE TABLE public.a (id integer);
      CREATE TABLE public.b (id integer);
      CREATE FUNCTION public.field(public.a) RETURNS uuid AS $$ SELECT NULL::uuid $$ LANGUAGE sql;
      CREATE FUNCTION public.field(item public.b) RETURNS uuid AS $$ SELECT NULL::uuid $$ LANGUAGE sql;
      CREATE FUNCTION private.hidden(public.b) RETURNS uuid AS $$ SELECT NULL::uuid $$ LANGUAGE sql;
      CREATE FUNCTION public.multi(public.b, integer) RETURNS uuid AS $$ SELECT NULL::uuid $$ LANGUAGE sql;
      CREATE FUNCTION public.related(public.b) RETURNS SETOF uuid AS $$ SELECT NULL::uuid $$ LANGUAGE sql;
      DROP FUNCTION public.field(public.a);
    `);
    const { computedFields } = buildCanonicalSchema(baseline, []);
    assert.deepEqual([...computedFields.get("a") ?? []], []);
    assert.deepEqual([...computedFields.get("b") ?? []], ["field"]);
  });

  it("rejects the exact places.country defect", () => {
    const found = findUndeclaredReferences(fixture, [{
      file: "src/services/media/MediaProjectionService.ts",
      line: 367, table: "places", method: "select",
      columns: ["id", "name", "city", "country", "neighborhood"],
    }], new Set());
    assert.equal(found.length, 1);
    assert.equal(found[0]!.table, "places");
    assert.equal(found[0]!.column, "country");
    assert.match(found[0]!.where[0]!, /MediaProjectionService\.ts:367/);
  });

  it("accepts the corrected reference", () => {
    const found = findUndeclaredReferences(fixture, [{
      file: "x.ts", line: 1, table: "places", method: "select",
      columns: ["id", "name", "city", "country_code", "neighborhood"],
    }], new Set());
    assert.deepEqual(found, []);
  });

  it("declines to judge a table the model could not build", () => {
    // Over-flagging blocks unrelated work; silence about an unmodelled table is
    // the safe direction, and the live check still owns it.
    const s: CanonicalSchema = {
      computedFields: new Map(),
      columns: new Map([["weird", new Set(["id"])]]),
      unmodelled: new Set(["weird"]),
      sources: { baseline: "fixture", migrationFiles: 0 },
    };
    assert.deepEqual(
      findUndeclaredReferences(s, [{
        file: "x.ts", line: 1, table: "weird", method: "select", columns: ["anything"],
      }], new Set()),
      [],
    );
  });

  it("honours the undeclared-live allowlist but only for listed columns", () => {
    const sites = [{
      file: "x.ts", line: 1, table: "places", method: "select",
      columns: ["country", "neighborhood"],
    }];
    assert.deepEqual(findUndeclaredReferences(fixture, sites, new Set(["places.country"])), []);
    assert.equal(findUndeclaredReferences(fixture, sites, new Set(["places.other"])).length, 1);
  });

  it("resolves all Finance reconciliation reads including both dispute snapshots", () => {
    const dir = resolve(API_ROOT, "src/services/payments/bookingPayments");
    const store = resolve(dir, "supabaseStore.ts");
    const { sites, skipped } = extractSchemaReferences(API_ROOT, [
      store, ...["refund", "payout", "dispute"].map(name => resolve(dir, name + "Reconciliation.ts")),
    ]);
    const lines = readFileSync(store, "utf8").split("\n");
    const start = lines.findIndex(line => line.startsWith("export const financeSelect = {"));
    const end = lines.findIndex((line, i) => i > start && line === "};");
    assert.ok(start >= 0 && end > start);
    const inScope = (s: { file: string; line: number }) =>
      !s.file.endsWith("/supabaseStore.ts") || (s.line > start && s.line <= end);
    assert.deepEqual(skipped.filter(inScope), []);
    const reads = sites.filter(inScope).filter(s => s.method === "select");
    assert.deepEqual(reads.filter(s => s.unresolved || !s.columns.length), []);
    assert.deepEqual(reads.map(s => s.table).sort(), [
      "rent_buddy_booking_payments", "rent_buddy_booking_payments", "rent_buddy_booking_payments",
      "rent_buddy_monthly_payouts", "rent_buddy_payment_refunds",
    ]);
    assert.ok(reads.some(s => s.columns.includes("disputes") && s.columns.includes("updated_at")));
  });

  it("finds nothing new in routes+services, the dirs the live check also covers", () => {
    const { sites } = extractSchemaReferences(API_ROOT, [
      resolve(API_ROOT, "src/routes"), resolve(API_ROOT, "src/services"),
    ]);
    assert.ok(sites.length > 1000, `only ${sites.length} references extracted — the scan broke`);
    assert.deepEqual(
      findUndeclaredReferences(schema(), sites).map((f) => `${f.table}.${f.column}`),
      [],
    );
  });

  it("scans BEYOND routes+services, where the recurrence was actually hiding", () => {
    // check:write-path-columns only ever looked at routes+services. Sweeping the
    // rest found `places.country` a THIRD time, in src/lib — plus ten more dead
    // references, all verified missing in production. A check that cannot see
    // src/lib could not have caught any of them.
    const { sites } = extractSchemaReferences(API_ROOT, [
      resolve(API_ROOT, "src/lib"),
      resolve(API_ROOT, "src/compass"),
      resolve(API_ROOT, "src/scripts"),
    ]);
    assert.ok(sites.length > 500, `only ${sites.length} references outside routes+services`);
    const found = findUndeclaredReferences(schema(), sites).map((f) => `${f.table}.${f.column}`);

    // ── THE PROBE NO LONGER DEPENDS ON A LIVE DEFECT ────────────────────────
    // This assertion used to name whichever dead reference happened to survive
    // in src/lib — places.country, then close_friends.friend_id, then
    // posts.view_count — and its own comment said to "move this probe to
    // whichever one remains". As of 2026-09-06 NONE remains: the ratchet is
    // empty, so there is no live defect left to point at. A coverage guard whose
    // evidence is the very bug it exists to catch cannot outlive the fix, so
    // rather than re-point it at nothing it is rebuilt on two properties that
    // hold whether or not the codebase currently carries debt.
    //
    // (1) REACH — the scan really produced sites from each root. A regression
    // that silently stopped walking src/lib would leave findings empty and make
    // every "found nothing" assertion below vacuously true for that whole tree.
    for (const root of ["src/lib/", "src/compass/", "src/scripts/"]) {
      assert.ok(
        sites.some((s) => s.file.startsWith(root)),
        `no references extracted from ${root} — the scan is not reaching it, so any ` +
          `"no undeclared references" result is vacuous for that whole tree`,
      );
    }

    // (2) DETECTION — a src/lib site is still JUDGED, not merely collected.
    // Proven against a doctored schema with one real column removed, so the
    // positive control needs no defect in the tree.
    const libSite = sites.find((s) => s.file.startsWith("src/lib/") && s.columns.length > 0
      && isModelledForProbe(schema(), s.table, s.columns[0]!));
    assert.ok(libSite, "no modelled src/lib reference to probe with");
    const doctored = withColumnRemoved(schema(), libSite!.table, libSite!.columns[0]!);
    const probe = findUndeclaredReferences(doctored, [libSite!]).map((f) => `${f.table}.${f.column}`);
    assert.deepEqual(
      probe, [`${libSite!.table}.${libSite!.columns[0]}`],
      "a src/lib reference to a column the schema does not model was NOT reported — detection " +
        "has regressed for that tree, independently of whether any real dead reference exists",
    );
    // And the founding defect must not come back a FOURTH time.
    assert.ok(
      !found.includes("places.country"),
      "places.country is back — the table has country_code and has never had country",
    );
  });

});

describe("static schema-reference check — cannot be starved", () => {
  it("the extractor reaches no network and reads no credentials", () => {
    // The whole reason this is a separate module: it used to be welded to
    // checkWritePathColumns' live-credential guard, so nothing without a
    // database could reuse it.
    const src = readFileSync(
      resolve(API_ROOT, "src/scripts/lib/schemaReferenceExtract.ts"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    for (const forbidden of [
      "ciProdReadOnlyAuditGuard", "process.env", "fetch(", "api.supabase.com",
    ]) {
      assert.ok(!code.includes(forbidden),
        `schemaReferenceExtract.ts references ${forbidden} — that re-creates the ` +
          "coupling this module exists to remove, and the static check would " +
          "become starvable again");
    }
  });

  it("the canonical model reaches no network either", () => {
    const src = readFileSync(
      resolve(API_ROOT, "src/scripts/lib/canonicalSchema.ts"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    for (const forbidden of ["fetch(", "process.env", "api.supabase.com"]) {
      assert.ok(!code.includes(forbidden),
        `canonicalSchema.ts references ${forbidden}`);
    }
  });

  it("the static check runs in ci.yml, not only in the live-DB lane", () => {
    const ci = readFileSync(resolve(API_ROOT, "../../.github/workflows/ci.yml"), "utf8");
    assert.match(ci, /check:schema-references/,
      "check:schema-references is not wired into ci.yml — if it only runs on the " +
        "live-DB lane it inherits exactly the starvation it was built to escape");
  });

  it("the live check still exists and still owns the live question", () => {
    const pkg = JSON.parse(readFileSync(resolve(API_ROOT, "package.json"), "utf8"));
    assert.ok(pkg.scripts["check:write-path-columns"],
      "the live check was removed — static and live answer different questions " +
        "(code-vs-declared vs declared-vs-database) and neither implies the other");
    assert.ok(pkg.scripts["check:schema-references"], "the static check is not registered");
  });
});

// A select list built by concatenating an imported constant is only PARTIALLY
// resolvable: the extractor follows no import, so the site is marked `unresolved`
// and neither check:schema-references (static) nor check:write-path-columns (live)
// verifies its columns. The live check reports such a site as a NEW blind spot, but
// it runs only in the credential-bearing check:all job -- on PR #763 that report sat
// behind the stack's own migration reds (run 39042377200,
// src/routes/tripDecisions.ts:134). The read is the decision surface's TR139
// privacy filter input, so the columns it names are exactly the ones that matter.
describe("the decision surface's trip_goals read is statically checkable", () => {
  it("is fully resolved and names the visibility columns goalsVisibleTo reads", () => {
    const { sites } = extractSchemaReferences(API_ROOT, [resolve(API_ROOT, "src/routes")]);
    const goalReads = sites.filter((s) => s.file === "src/routes/tripDecisions.ts" && s.table === "trip_goals");
    assert.ok(goalReads.length > 0, "the trip_goals read in routes/tripDecisions.ts was not extracted at all");
    for (const s of goalReads) {
      assert.equal(s.unresolved, false, `tripDecisions.ts:${s.line} ${s.method} on trip_goals is only partially resolvable`);
      for (const c of ["scope", "owner_user_id", "weight"]) {
        assert.ok(s.columns.includes(c), `tripDecisions.ts:${s.line} does not name trip_goals.${c}`);
      }
    }
  });
});
