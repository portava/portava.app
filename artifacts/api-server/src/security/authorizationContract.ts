/**
 * authorizationContract.ts — the pure model + evaluator for the client-write
 * authorization boundary. NO I/O to Supabase; safe to import from tests.
 *
 * The CLI guard (src/scripts/checkAuthorizationContract.ts) fetches the live state
 * and calls evaluateContract(); the self-test
 * (src/test/authorizationContractGuard.test.ts) imports the same pure functions.
 * The approved boundary itself is src/security/authorization-contract.json.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const CONTRACT_PATH = join(__dirname, "authorization-contract.json");

export interface PolicyContract { name: string; cmd: string; permissive: boolean; roles: string[]; }
/**
 * A rule that MAY be there: a database may carry an earlier design. Only a restrictive rule can be entered,
 * because it can only take rows away, and only in its exact form. `using` and `check` are the expressions as
 * PostgreSQL prints them (pg_get_expr); null means that the rule has none.
 */
export interface OptionalPolicyContract extends PolicyContract { permissive: false; using: string; check: string | null; }
export interface TableContract {
  note?: string;
  tableGrants: Record<string, string[]>;
  insertCols: Record<string, string[]>;
  updateCols: Record<string, string[]>;
  policies: PolicyContract[];
  optionalPolicies?: OptionalPolicyContract[];
}
export interface Contract { tables: Record<string, TableContract>; }

export interface GrantRow { table_name: string; grantee: string; privilege_type: string; }
export interface ColRow { table_name: string; grantee: string; privilege_type: string; column_name: string; }
export interface PolicyRow {
  table_name: string; name: string; cmd: string; permissive: boolean; roles: string[];
  /** The expressions as PostgreSQL prints them. A row without them never matches an optional rule. */
  using?: string | null; check?: string | null;
}

const CLIENT_ROLES = ["anon", "authenticated"];
const sortUniq = (a: string[]): string[] => Array.from(new Set(a)).sort();
const eqSet = (a: string[], b: string[]): boolean => {
  const x = sortUniq(a), y = sortUniq(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

/** Reads the contract. An optional rule that is permissive, inexact or also required is refused. */
export function loadContract(text: string = readFileSync(CONTRACT_PATH, "utf8")): Contract {
  const contract = JSON.parse(text) as Contract;
  const said = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";
  for (const [table, c] of Object.entries(contract.tables)) {
    for (const p of c.optionalPolicies ?? []) {
      const exact = said(p.name) && said(p.cmd) && said(p.using) && (p.check === null || said(p.check))
        && Array.isArray(p.roles) && p.roles.length > 0 && p.roles.every(said);
      if (p.permissive !== false || !exact || c.policies.some((q) => q.name === p.name)) {
        throw new Error(`authorization contract, ${table}: the optional RLS policy ${p.name} must be restrictive, `
          + "name its command, roles, using and check exactly, and not be a required policy too");
      }
    }
  }
  return contract;
}

const isOptional = (c: TableContract, live: PolicyRow): boolean => live.permissive === false
  && (c.optionalPolicies ?? []).some((p) => p.name === live.name && p.cmd === live.cmd && eqSet(p.roles, live.roles)
    && p.using === live.using && p.check === live.check);

/**
 * The pure comparison: given the approved contract and the live authorization
 * state, return human-readable violations (empty = the contract holds). No I/O,
 * so the self-test can exercise every branch offline.
 */
export function evaluateContract(
  contract: Contract,
  grantRows: GrantRow[],
  colRows: ColRow[],
  polRows: PolicyRow[],
): string[] {
  const violations: string[] = [];
  const violation = (table: string, msg: string): void => { violations.push(`  [${table}] ${msg}`); };

  for (const table of Object.keys(contract.tables)) {
    const c = contract.tables[table];

    // ── Invariant 1: table-level client grants must EQUAL the approved set ──
    for (const role of CLIENT_ROLES) {
      const live = sortUniq(grantRows.filter((r) => r.table_name === table && r.grantee === role).map((r) => r.privilege_type));
      const approved = sortUniq(c.tableGrants[role] ?? []);
      if (!eqSet(live, approved)) {
        const extra = live.filter((p) => !approved.includes(p));
        const missing = approved.filter((p) => !live.includes(p));
        violation(table, `table grants for ${role} drifted: live=[${live.join(",") || "none"}] approved=[${approved.join(",") || "none"}]`
          + (extra.length ? ` — BROADENED: +[${extra.join(",")}]` : "")
          + (missing.length ? ` — narrowed: -[${missing.join(",")}]` : ""));
      }
    }

    // ── Invariant 2: client INSERT/UPDATE column grants must EQUAL the approved allowlist ──
    for (const [priv, approvedMap] of [["INSERT", c.insertCols], ["UPDATE", c.updateCols]] as const) {
      for (const role of CLIENT_ROLES) {
        const live = sortUniq(colRows.filter((r) => r.table_name === table && r.grantee === role && r.privilege_type === priv).map((r) => r.column_name));
        const approved = sortUniq(approvedMap[role] ?? []);
        if (!eqSet(live, approved)) {
          const extra = live.filter((col) => !approved.includes(col));
          violation(table, `${role} ${priv} columns drifted: live=[${live.join(",") || "none"}] approved=[${approved.join(",") || "none"}]`
            + (extra.length ? ` — NEWLY CLIENT-WRITABLE (server-owned?): +[${extra.join(",")}]` : ""));
        }
      }
    }

    // ── Invariant 3: RLS policy set must EQUAL the approved set, apart from an optional rule in its exact form ──
    const key = (p: { name: string; cmd: string; permissive: boolean; roles: string[] }) =>
      `${p.name}|${p.cmd}|${p.permissive ? "P" : "R"}|${sortUniq(p.roles).join("+")}`;
    const livePolicies = polRows.filter((r) => r.table_name === table && !isOptional(c, r)).map(key).sort();
    const approvedPolicies = c.policies.map(key).sort();
    if (!eqSet(livePolicies, approvedPolicies)) {
      const added = livePolicies.filter((p) => !approvedPolicies.includes(p));
      const removed = approvedPolicies.filter((p) => !livePolicies.includes(p));
      if (added.length) violation(table, `UNAPPROVED RLS policy present: ${added.join("  ,  ")} — add it to the contract in this PR if intentional.`);
      if (removed.length) violation(table, `approved RLS policy missing: ${removed.join("  ,  ")} — update the contract if this removal is intentional.`);
    }
  }
  return violations;
}
