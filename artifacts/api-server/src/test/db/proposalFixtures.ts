/** Reads proposal fixtures, migrations and rollbacks as text, so a test can prove a guard and a restored body without a database. Not a test file. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

const FIXTURES = new URL("./fixtures/", import.meta.url), MIGRATIONS = new URL("../../migrations/", import.meta.url);
const ROLLBACKS = new URL("../../../../../db/rollback/", import.meta.url);

export const md5 = (text: string) => createHash("md5").update(text).digest("hex");
export const fixture = (name: string) => readFileSync(new URL(`${name}.sql`, FIXTURES), "utf8");
function only(dir: URL, name: RegExp) {
  const found = readdirSync(dir).filter((f) => name.test(f));
  assert.equal(found.length, 1, `one file for ${name}: ${found.join(", ")}`);
  return readFileSync(new URL(found[0]!, dir), "utf8");
}
export const migration = (n: number) => only(MIGRATIONS, new RegExp(`^${n}_.*\\.sql$`));
export const rollback = (n: number) => only(ROLLBACKS, new RegExp(`-${n}-.*-rollback\\.sql$`));
const HELD = new URL("../../../../../docs/qualification/migration-crosswalk-dec18/held/", import.meta.url);
/** Files without the owner's approval. They are in no chain, so a suite installs one itself, and nothing else does. */
export const held = (n: number) => only(HELD, new RegExp(`^${n}_.*\\.sql$`));
export const heldRollback = (n: number) => only(HELD, new RegExp(`-${n}-.*-rollback\\.sql$`));
/** Newer numbered files that changed or need what an older one installs, oldest first. 4434 is on 4391 and 4429 and comes off before them. */
export const ABOVE: Readonly<Record<number, readonly number[]>> = { 4333: [4431], 4369: [4391, 4429], 4391: [4429], 4440: [4471] };
/** The rollbacks that have to run before the one of `n`, in their order. */
export const rollbackAbove = (n: number) => [...ABOVE[n]!].reverse().map(rollback);
/** A script beside the rollbacks that is a step of its own, by its full name. */
export const script = (name: string) => readFileSync(new URL(`${name}.sql`, ROLLBACKS), "utf8");
/** 4474, 4473 and 4471 taken out where they are installed, newest first: the rollback of 4440 refuses above 4471, and the one of 4471 above the other two. */
const proposalsOff = () => ([[4474, "-- 4474. The row is locked"], [4473, "-- 4473 begin"], [4471, "-- 4471. A proposal"]] as const).map(([n, mark]) => `DO $above$ BEGIN
  IF position('${mark}' IN pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure))>0 THEN EXECUTE $undo${n}$${rollback(n).replace(/^(BEGIN|COMMIT);$/gm, "")}$undo${n}$; END IF;
END $above$;`).join("\n");
/** What stands on 4440, for a clone: 4474, 4473 and 4471, and 4441. Other suites leave departures behind, and here nobody waits for their notices. */
export const noticesOff = () => rollback(4441).replace(/^BEGIN;$/m, () => `BEGIN;\n${proposalsOff()}\nDELETE FROM public.trip_departure_notices;`);
/** The 4329 rollback without its check on returned travelers: as it was before that check, or where only the order matters. */
export const chatsOff = () => {
  const text = rollback(4329), bare = text.replace(/DO \$guard\$[^]*?END \$guard\$;\n/, "");
  assert.notEqual(bare, text, "4329 checks returned travelers");
  return bare;
};
/** The check at the start of a rollback that refuses while a later migration is installed. */
export const orderOf = (n: number) => {
  const found = /DO \$order\$[^]*?END \$order\$;/.exec(rollback(n));
  assert.ok(found, `${n} asks for the later files`);
  return found[0];
};

/** pg_proc.prosrc as this file would store it: the text between the dollar quotes of the one definition of `fn`. */
export function bodyOf(sql: string, fn: string) {
  const at = [...sql.matchAll(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${fn}\\(`, "g"))].map((m) => m.index!);
  assert.equal(at.length, 1, `one definition of ${fn}`);
  const quote = /AS (\$[a-z_0-9]*\$)/g;
  quote.lastIndex = at[0]!;
  const open = quote.exec(sql)!, from = open.index + open[0].length;
  return sql.slice(from, sql.indexOf(open[1]!, from));
}
/** Everything after the dollar-quoted header: the function's name, arguments and attributes, up to its body. */
export const headerOf = (sql: string, fn: string) =>
  new RegExp(`CREATE (?:OR REPLACE )?(FUNCTION public\\.${fn}\\([\\s\\S]*?)AS \\$`).exec(sql)![1]!.replace(/\s+/g, " ");
/** The md5 a guard in this file asks for. */
export const guardOf = (sql: string) => {
  const found = [...sql.matchAll(/IS DISTINCT FROM\s+'([0-9a-f]{32})'/g)].map((m) => m[1]!);
  assert.equal(found.length, 1, "one md5 guard");
  return found[0]!;
};
/** The statements between the file's BEGIN and COMMIT, to run inside a transaction the test rolls back. */
export function bare(sql: string) {
  const from = sql.indexOf("BEGIN;"), to = sql.lastIndexOf("COMMIT;");
  assert.ok(from >= 0 && to > from && sql.slice(0, from).replace(/^--.*$/gm, "").trim() === "" && sql.slice(to + 7).trim() === "", "one transaction");
  return sql.slice(from + 6, to);
}
/** On a private copy, restore the 4476 host rule before taking 4476 out.
 * Local replay omits deployment receipts. Reapply 4499 and record those exact
 * bytes, leaving a conflicting receipt in place for the rollback to reject. */
export function restore4476Host() {
  const filename = "4499_telegraph_host_eligibility.sql";
  const sql = readFileSync(new URL(filename, MIGRATIONS), "utf8");
  const checksum = createHash("sha256").update(sql).digest("hex");
  return `BEGIN;
${bare(sql)}
INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by)
  VALUES ('${filename}', '${checksum}', 'ci') ON CONFLICT (filename) DO NOTHING;
${bare(rollback(4499))}
COMMIT;`;
}
/** A rollback text without the lines a proposal added between its markers, and without the proposal's header. */
export const withoutAdded = (sql: string) => sql.slice(sql.indexOf("BEGIN;")).replace(/^[ ]*-- added \(.*\n(?:.*\n)*?[ ]*-- end added\n/gm, "");
