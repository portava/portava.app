/**
 * Migration 4399 took every client right on the tables the app does not read itself, and kept their
 * row policies. Older suites prove such a policy, or the rights an older migration left, by acting
 * as anon or authenticated. They start here from the rights those tables had before 4399
 * (clientRightsBefore4399.json, read from the chain through 4390) and put today's back at the end.
 * The suites share one database and run one after the other.
 *
 * So a pass in such a suite says nothing about what a client may do today.
 * clientDatabaseAccess.db.test.ts pins that.
 */
import { readFileSync } from "node:fs";
import { after } from "node:test";
import { HAVE_DB, exec, rows } from "./localDb.js";

type Rights = Partial<Record<"anon" | "authenticated", Record<string, "*" | string[]>>>; // "*": the whole table
const BEFORE_4399 = JSON.parse(
  readFileSync(new URL("./clientRightsBefore4399.json", import.meta.url), "utf8"),
) as Record<string, Rights>;

function rightsOf(table: string): Rights {
  return rows<{ rights: Rights | null }>(`SELECT json_object_agg(r, held) AS rights FROM (
    SELECT r, json_object_agg(p, v) AS held FROM (
      SELECT r, p, CASE WHEN has_table_privilege(r, c.oid, p) THEN to_json('*'::text) ELSE (
        SELECT to_json(array_agg(a.attname ORDER BY a.attname)) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0
          AND NOT a.attisdropped AND p <> 'DELETE' AND has_column_privilege(r, c.oid, a.attnum, p)) END AS v
      FROM pg_class c, unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
      WHERE c.oid = 'public.${table}'::regclass) x WHERE v IS NOT NULL GROUP BY r) y`)[0]!.rights ?? {};
}

/** SELECT last: the order the old files granted in, and an ACL keeps that order. */
const setRights = (table: string, rights: Rights) => [
  `REVOKE ALL ON TABLE public.${table} FROM anon, authenticated;`,
  ...Object.entries(rights).flatMap(([role, held]) => Object.entries(held!).map(([privilege, columns]) =>
    `GRANT ${privilege}${columns === "*" ? "" : ` (${columns.join(", ")})`} ON TABLE public.${table} TO ${role};`))
    .sort((a, b) => Number(a.startsWith("GRANT SELECT")) - Number(b.startsWith("GRANT SELECT"))),
].join("\n");

/** The same as SQL, for a script that is undone. */
export function grantsBefore4399(...tables: string[]): string {
  const missing = tables.filter((t) => !BEFORE_4399[t]);
  if (missing.length) throw new Error(`not in clientRightsBefore4399.json: ${missing.join(", ")}`);
  return tables.map((t) => setRights(t, BEFORE_4399[t]!)).join("\n");
}

export function clientRightsAsBefore4399(...tables: string[]): void {
  if (!HAVE_DB) return;
  const before = grantsBefore4399(...tables);
  const today = tables.map((t) => setRights(t, rightsOf(t))).join("\n");
  exec(before, { single: true });
  after(() => { exec(today, { single: true }); });
}
