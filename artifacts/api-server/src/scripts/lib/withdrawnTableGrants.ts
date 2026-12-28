/**
 * audit:schema: which table grants of older migrations a later migration took back.
 *
 * The auditor reads every GRANT as a promise. A REVOKE further down the chain ends that promise,
 * and without this module the four privileges of owner decision D1 of 2026-12-18
 * (docs/qualification/migration-crosswalk-dec18) were reported as missing on every database where
 * the decision holds.
 *
 * It must not hide a real gap, so it is narrow in one direction and wide in the other:
 *  - A REVOKE counts only as a plain top-level statement on named tables for a named role, in a file
 *    that the ledger of the audited database records. One inside a DO block, a function or a string
 *    may not run, so it ends nothing. Nor does one on columns, on ALL TABLES or of the grant option.
 *    Where the file is not recorded, the older grant is still promised.
 *  - A later GRANT counts wherever a statement can stand, in a DO block and in a literal loop too,
 *    recorded or not. It renews the promise.
 *
 * Function grants are left alone: the auditor knows functions by name only, and a REVOKE of one
 * overload would end the promise of another. Pure: no files, no network, no environment.
 */
import { blankSqlComments, expandForeachLiteralLoops, SQL_STATEMENT_LEAD } from "./liveVsCanonicalCore.js";
import { relationClaimKey } from "./schemaClaimResolution.js";

export interface ChainFile { name: string; sql: string }
export interface GrantEvent { kind: "grant" | "revoke"; key: string }

const ALL = ["select", "insert", "update", "delete", "truncate", "references", "trigger"];
const NAME = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`;
const TARGET = new RegExp(String.raw`^(?:(${NAME})\.)?(${NAME})$`);
const ROLE = new RegExp(`^${NAME}$`);
const bare = (id: string) => id.replace(/^"|"$/g, "").toLowerCase();

/** Blanks string literals and dollar-quoted bodies, so that only top-level statements are left. */
function topLevelOnly(src: string): string {
  return src.replace(/'(?:[^']|'')*'|(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1/g, (m) => m.replace(/[^\n]/g, " "));
}

function read(src: string, kind: GrantEvent["kind"]): Array<GrantEvent & { at: number }> {
  const out: Array<GrantEvent & { at: number }> = [];
  const re = kind === "grant"
    ? /\bgrant\s+([^;']+?)\s+on\s+([^;']+?)\s+to\s+([^;']+)/gi
    : /\brevoke\s+([^;']+?)\s+on\s+([^;']+?)\s+from\s+([^;']+)/gi;
  for (const m of src.matchAll(re)) {
    const at = m.index!;
    if (!SQL_STATEMENT_LEAD.test(src.slice(Math.max(0, at - 32), at))) continue;
    if (/^grant\s+option\s+for\b/i.test(m[1]!)) continue;
    if (/^(?:function|procedure|routine|sequence|schema|database|type|domain|language|foreign|large|parameter|tablespace|all)\s/i.test(m[2]!)) continue;
    // A privilege with a column list is not a bare word, so it is left out.
    const privileges = m[1]!.split(/,(?![^(]*\))/).map((p) => p.trim().toLowerCase())
      .flatMap((p) => (/^all(?:\s+privileges)?$/.test(p) ? ALL : /^[a-z]+$/.test(p) ? [p] : []));
    const roles = m[3]!.replace(/\b(?:with\s+grant\s+option|granted\s+by|cascade|restrict)\b[\s\S]*$/i, "")
      .split(",").map((r) => r.trim()).filter((r) => ROLE.test(r)).map(bare);
    for (const raw of m[2]!.replace(/^table\s+/i, "").split(",")) {
      const t = TARGET.exec(raw.trim());
      if (!t) continue;
      const table = relationClaimKey(t[1], bare(t[2]!));
      for (const role of roles) for (const p of privileges) out.push({ kind, key: `grant:${table}.${role}.${p}`, at });
    }
  }
  return out;
}

/** The table grants and the unconditional table revokes of one file, in the order they stand in it. */
export function grantEvents(sql: string): GrantEvent[] {
  const src = blankSqlComments(sql);
  const events = [...read(src, "grant"), ...read(topLevelOnly(src), "revoke")].sort((a, b) => a.at - b.at);
  // What a literal loop grants has no place in the text, so it counts as the last word of the file.
  return [...events, ...read(expandForeachLiteralLoops(src), "grant")].map(({ kind, key }) => ({ kind, key }));
}

/**
 * Claim key -> the recorded file that withdrew it, for every table grant whose last word in the
 * chain is a REVOKE. `chain` is in apply order and leaves out the files that are never applied.
 */
export function withdrawnTableGrants(chain: readonly ChainFile[], recorded: ReadonlySet<string>): Map<string, string> {
  const withdrawn = new Map<string, string>();
  for (const file of chain) {
    for (const e of grantEvents(file.sql)) {
      if (e.kind === "grant") withdrawn.delete(e.key);
      else if (recorded.has(file.name)) withdrawn.set(e.key, file.name);
    }
  }
  return withdrawn;
}
