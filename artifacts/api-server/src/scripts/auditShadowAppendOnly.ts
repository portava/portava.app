/**
 * discovery_shadow_serves append-only audit — READ-ONLY (SELECT only).
 *
 * WHY THIS EXISTS
 * ===============
 * `audit:schema` DOES model table grants — it parses the GRANT statements a
 * migration writes and checks each against information_schema.role_table_grants.
 * What it performs is a PRESENCE check, not an EQUALITY check, and the gap
 * between those two is exactly where this table's argument lives:
 *
 *   - it asks "is each grant a migration CLAIMED actually present?";
 *   - it cannot see EXCESS privilege beyond what was claimed;
 *   - and it does not model REVOKE at all (the word appears in that script only
 *     inside comments).
 *
 * So a migration that claims two privileges and leaves five more in place is
 * indistinguishable, to that audit, from one that claims two and holds two.
 * This script asserts the EXACT set instead, which is the only form of the
 * question that can answer "can this table be mutated".
 *
 * That gap was not theoretical. Migration 2092 states, in its own header, that
 * `service_role` receives INSERT and SELECT "and nothing else". It granted
 * exactly those two, so its grant claims were satisfied and `audit:schema` was
 * correct to report nothing. After the apply, the live grants were:
 *
 *     service_role: DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE
 *
 * The migration's REVOKE statements named PUBLIC, anon and authenticated but not
 * service_role, and Supabase's default privileges on the public schema grant ALL
 * to service_role at CREATE TABLE time. So the explicit GRANT added nothing that
 * was not already there, the documented mechanism did not land, and every gate
 * in CI went green — not because no gate looks at grants, but because the five
 * extra privileges and the revoke that was never written are both outside what
 * a presence check can express.
 *
 * The append-only property may well have survived on the trigger alone. That is
 * exactly the problem: the belt was missing and only the braces were holding,
 * and nothing in the system could tell anyone. D7=A's ground is that this table
 * cannot be mutated; a claim of that kind has to be checked against the live
 * catalog or it is a comment, not a constraint.
 *
 * WHAT IT ASSERTS
 * ===============
 *   1. GRANTS. Only INSERT plus legacy SELECT. With the retention migration,
 *      the service must read through the restricted projections and cannot
 *      read the base table. Never grant UPDATE, DELETE or TRUNCATE.
 *   2. NO CLIENT SURFACE. anon and authenticated hold no privilege at all.
 *   3. RLS is enabled.
 *   4. All THREE append-only triggers exist and are enabled: the row-level
 *      UPDATE trigger, the statement-level UPDATE trigger that makes
 *      `UPDATE ... WHERE false` fail, and the statement-level TRUNCATE trigger
 *      from 2093. The two statement-level ones exist so the property can be
 *      verified without writing anything to production.
 *
 * WHAT IT CANNOT SEE
 * ==================
 * It reads the catalog; it does not attempt a write. A privilege set that looks
 * correct but is overridden by something this query does not model would pass
 * here. The catalog is the best available evidence short of mutating production,
 * which is not a thing an audit may do.
 *
 * It also says nothing about whether the table is being WRITTEN correctly — only
 * that it cannot be rewritten afterwards.
 *
 * Exit codes:
 *   0  every assertion holds
 *   1  at least one assertion fails — the live state contradicts 2092/2093
 *   2  environment or API error; nothing was established
 *
 * Usage:
 *   pnpm run audit:shadow-append-only
 */

// Read-only audit front door. Imported for its side effect and hoisted, so it
// runs before any client is constructed whatever its textual position.
// See src/lib/ciProdReadOnlyAuditGuard.mjs and docs/ci/BOOTSTRAP.md.
import "../lib/ciProdReadOnlyAuditGuard.mjs";

import { usesShadowRetention, type ShadowPolicy } from "./lib/ciGrantHistory.js";

const TABLE = "discovery_shadow_serves";

/** Exactly what service_role may do. Anything else is a finding. */
const LEGACY_SERVICE_ROLE = ["INSERT", "SELECT"];
/** Roles that must hold nothing at all. */
const MUST_HOLD_NOTHING = ["anon", "authenticated"];
/**
 * Every trigger the append-only property rests on, across BOTH migrations that
 * establish it. 2092 wrote the two UPDATE triggers; 2093 added the TRUNCATE one.
 *
 * The TRUNCATE entry is here because this script shipped without it, and that
 * omission was the same defect it was written to catch, committed by the
 * catcher: it would have printed "append-only as documented" while the one
 * operation that empties the table in a single statement — firing neither
 * UPDATE trigger and producing no DELETE — went unverified.
 *
 * A verifier is only worth its output if its own list is complete. When a
 * migration adds a mechanism, it belongs here in the same change.
 */
const REQUIRED_TRIGGERS = [
  "discovery_shadow_serves_no_update",       // 2092 — row level
  "discovery_shadow_serves_no_update_stmt",  // 2092 — statement level
  "discovery_shadow_serves_no_truncate",     // 2093 — statement level
];

const SUPABASE_URL = process.env.SUPABASE_URL;
const ACCESS_TOKEN =
  process.env.SUPABASE_PROJECT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN;

if (!SUPABASE_URL || !ACCESS_TOKEN) {
  console.error(
    "ERROR: SUPABASE_URL and a Supabase token must be set.\n" +
      "       Set SUPABASE_PROJECT_TOKEN (project-scoped, preferred for CI)\n" +
      "       or SUPABASE_ACCESS_TOKEN (personal access token).",
  );
  process.exit(2);
}

const projectRef = new URL(SUPABASE_URL).hostname.split(".")[0];

async function liveQuery<T = Record<string, unknown>>(query: string): Promise<T[]> {
  const res = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/database/query`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    },
  );
  if (!res.ok) throw new Error(`Management API ${res.status}: ${await res.text()}`);
  return (await res.json()) as T[];
}

const findings: string[] = [];
function fail(msg: string) { findings.push(msg); }

async function main(): Promise<void> {
  // ── Does the table exist at all? ────────────────────────────────────────────
  const [rel] = await liveQuery<{ exists: boolean; rls: boolean }>(`
    SELECT to_regclass('public.${TABLE}') IS NOT NULL AS exists,
           COALESCE((SELECT relrowsecurity FROM pg_class
                      WHERE oid = to_regclass('public.${TABLE}')), false) AS rls;
  `);

  if (!rel?.exists) {
    console.error(
      `\n✖ ${TABLE} does not exist in this project.\n` +
      `  If migration 2092 has not been applied here, that is expected and this\n` +
      `  audit has established nothing. It exits 2 rather than 1: absence is not\n` +
      `  the same finding as a wrong privilege set.\n`,
    );
    process.exit(2);
  }

  console.log(`\n  table ${TABLE} .......... present`);
  if (rel.rls) {
    console.log("  row level security ...... ENABLED");
  } else {
    fail("RLS is DISABLED. 2092 enables it; a future route reaching this table with a user JWT would read every row.");
  }

  // ── Privileges ──────────────────────────────────────────────────────────────
  const grants = await liveQuery<{ grantee: string; privilege_type: string }>(`
    SELECT grantee, privilege_type
      FROM information_schema.role_table_grants
     WHERE table_schema = 'public' AND table_name = '${TABLE}'
     ORDER BY grantee, privilege_type;
  `);

  const byRole = new Map<string, Set<string>>();
  for (const g of grants) {
    if (!byRole.has(g.grantee)) byRole.set(g.grantee, new Set());
    byRole.get(g.grantee)!.add(g.privilege_type);
  }

  console.log("\n  live grants:");
  if (byRole.size === 0) console.log("    (none)");
  for (const [role, privs] of [...byRole].sort()) {
    console.log(`    ${role.padEnd(16)} ${[...privs].sort().join(", ")}`);
  }

  // Preserve 2093 on a clean main database. For a verified 4075, also
  // check both read-only projections and the additional event trigger.
  const [policy] = await liveQuery<ShadowPolicy>(`
    SELECT (SELECT checksum FROM public.schema_migration_ledger
              WHERE filename = '4075_discovery_shadow_event_retention.sql') AS receipt,
      to_regprocedure('public.discovery_shadow_event_cutoff()') IS NOT NULL AS helper,
      to_regclass('public.discovery_shadow_serves_visible') IS NOT NULL AS view,
      to_regclass('public.discovery_shadow_retention_policy') IS NOT NULL AS control_view,
      has_any_column_privilege('service_role','public.discovery_shadow_serves','SELECT') AS raw_read,
      CASE WHEN to_regclass('public.discovery_shadow_serves_visible') IS NULL OR to_regclass('public.discovery_shadow_retention_policy') IS NULL THEN false ELSE
        has_table_privilege('service_role','public.discovery_shadow_serves_visible','SELECT')
        AND has_table_privilege('service_role','public.discovery_shadow_retention_policy','SELECT')
        AND NOT has_table_privilege('service_role','public.discovery_shadow_serves_visible','INSERT,UPDATE,DELETE')
        AND NOT has_any_column_privilege('anon','public.discovery_shadow_serves_visible','SELECT')
        AND NOT has_any_column_privilege('authenticated','public.discovery_shadow_serves_visible','SELECT')
        AND NOT has_any_column_privilege('anon','public.discovery_shadow_retention_policy','SELECT')
        AND NOT has_any_column_privilege('authenticated','public.discovery_shadow_retention_policy','SELECT')
        AND NOT has_table_privilege('service_role','public.discovery_shadow_retention_policy','INSERT,UPDATE,DELETE')
      END AS safe_view;`);
  const scoped = usesShadowRetention(policy);
  const allowed = new Set(scoped ? ["INSERT"] : LEGACY_SERVICE_ROLE);
  const triggersToCheck = scoped ? [...REQUIRED_TRIGGERS, "discovery_shadow_guard_event"] : REQUIRED_TRIGGERS;
  const svc = byRole.get("service_role") ?? new Set<string>();
  const extra = [...svc].filter((p) => !allowed.has(p)).sort();
  const missing = [...allowed].filter((p) => !svc.has(p)).sort();

  if (extra.length > 0) {
    fail(
      `service_role holds ${extra.join(", ")} on ${TABLE}. The active schema allows ${[...allowed].join(", ")}. ` +
      (extra.includes("TRUNCATE")
        ? " TRUNCATE is the sharpest of these: it empties the table without firing either UPDATE trigger."
        : ""),
    );
  }
  if (missing.length > 0) {
    fail(`service_role is MISSING ${missing.join(", ")} on ${TABLE}. Shadow observations cannot be written.`);
  }

  for (const role of MUST_HOLD_NOTHING) {
    const held = byRole.get(role);
    if (held && held.size > 0) {
      fail(`${role} holds ${[...held].sort().join(", ")} on ${TABLE}. This table has no client surface by design.`);
    }
  }

  // ── Triggers ────────────────────────────────────────────────────────────────
  // pg_trigger, not information_schema.triggers: the latter does not list
  // TRUNCATE triggers and reports one row per event, which makes "is it enabled"
  // unanswerable. tgenabled 'D' is a disabled trigger — present, and doing
  // nothing, which is the worst of both states to be blind to.
  const triggers = await liveQuery<{ tgname: string; tgenabled: string }>(`
    SELECT tgname, tgenabled
      FROM pg_trigger
     WHERE tgrelid = to_regclass('public.${TABLE}') AND NOT tgisinternal
     ORDER BY tgname;
  `);
  const trigByName = new Map(triggers.map((t) => [t.tgname, t.tgenabled]));

  console.log("\n  append-only triggers:");
  for (const name of triggersToCheck) {
    const state = trigByName.get(name);
    if (state === undefined) {
      console.log(`    ${name.padEnd(42)} MISSING`);
      fail(`trigger ${name} is missing. The append-only property is not enforced.`);
    } else if (state === "D") {
      console.log(`    ${name.padEnd(42)} DISABLED`);
      fail(`trigger ${name} exists but is DISABLED — present and doing nothing.`);
    } else {
      console.log(`    ${name.padEnd(42)} enabled`);
    }
  }

  // ── Verdict ─────────────────────────────────────────────────────────────────
  if (findings.length === 0) {
    console.log(
      `\n✔ ${TABLE} is append-only as documented.\n` +
      `  service_role base grants: ${[...allowed].join(", ")}. anon/authenticated: nothing. RLS on.\n` +
      `  All ${triggersToCheck.length} append-only triggers present and enabled.\n`,
    );
    return;
  }

  console.error(`\n✖ ${findings.length} finding(s) — the live state contradicts what the migrations claim:\n`);
  for (const f of findings) console.error(`  • ${f}`);
  console.error(
    `\n  This is the stated-intent-versus-live-state gap. Fix the DATABASE to match\n` +
    `  the claim, or change the claim — but do not leave a migration asserting a\n` +
    `  constraint the catalog does not have.\n`,
  );
  process.exit(1);
}

main().catch((err) => {
  console.error(`\n✖ audit could not run: ${err instanceof Error ? err.message : String(err)}`);
  console.error("  Nothing was established.\n");
  process.exit(2);
});
