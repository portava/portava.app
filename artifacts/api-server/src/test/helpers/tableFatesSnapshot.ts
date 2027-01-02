/** The measured fates as a file that a person can read, and that the check and the suite compare with.
 *
 *   LOCAL_DB_URL=... node --import tsx/esm src/test/helpers/tableFatesSnapshot.ts
 *
 * measures every table again on a copy of that database (about three minutes) and writes
 * the file. Run it after a migration that brings a table or a key to a person, read the
 * difference, and commit it. It is evidence and decides nothing. */
import { writeFileSync } from 'node:fs';
import './withoutRulings.js'; // measured is what a deletion does without the rulings: the evidence under the proposals
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { TABLE_FATES_PATH, type KnownFate } from '../../lib/deletion/tableFates.js';
import { measureFates, openFates, searchEverywhere, type Fate } from './tableFates.js';
import { danglingReferences } from './syntheticRows.js';
import { pressedPostgresServer } from '../db/pressedPostgres.js';

const bare = (table: string) => table.replace(/^public\./, '');
/** What refused, without the words around it. */
const reason = (note = '') => /erasure_held:([\w,]+)/.exec(note)?.[1]?.replaceAll('_', ' ') ?? /constraint "(\w+)"/.exec(note)?.[1] ?? /(generated_column \w+|not_found_again)/.exec(note)?.[1] ?? /^(\w+):/.exec(note)?.[1];
export const known = ({ table, column, link, to, outcome, note }: Fate): KnownFate => ({ table: bare(table), column, link, ...(to && { to: bare(to) }), outcome, ...((outcome === 'held' || outcome === 'not made') && { why: reason(note) }) });
export const linkOf = ({ table, column, link, to }: Pick<KnownFate, 'table' | 'column' | 'link' | 'to'>) => `${table}.${column}${link === 'attached' ? ` on ${to}` : ''}`;
const README = 'What a real local deletion left in each table. Written by src/test/helpers/tableFatesSnapshot.ts, never by hand. own: the column names the person who left. '
  + 'attached: the row belongs to somebody else and hangs on a row of theirs. gone: the row went. unnamed: it stayed without them. left: it still names them. untouched: it hangs on a row that stayed. held: the deletion refused.';

export function serializeFates(fates: readonly KnownFate[]): string {
  const lines = [...fates].sort((a, b) => (a.link + linkOf(a) < b.link + linkOf(b) ? -1 : 1)).map(fate => `  ${JSON.stringify(fate)}`);
  return `{\n "_readme": ${JSON.stringify(README)},\n "fates": [\n${lines.join(',\n')}\n ]\n}\n`;
}

export const KEYS_CHECK_PATH = new URL('../../../../../docs/qualification/deletion-table-rulings/table-keys-check.sql', import.meta.url).pathname;
/** Every key that a deletion follows, from the sign-in identity on, with what it does. */
const FOLLOWED = `WITH RECURSIVE reach(rel) AS (
    SELECT c.oid FROM pg_class c WHERE c.oid IN ('auth.users'::regclass,'public.profiles'::regclass)
    UNION SELECT k.conrelid FROM reach r JOIN pg_constraint k ON k.confrelid=r.rel AND k.contype='f' AND k.confdeltype='c')
  SELECT k.conrelid::regclass::text AS child, (SELECT string_agg(a.attname,',' ORDER BY u.at) FROM unnest(k.conkey) WITH ORDINALITY u(num,at) JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=u.num) AS columns,
    k.confrelid::regclass::text AS parent, k.confdeltype::text AS rule
  FROM pg_constraint k JOIN reach r ON r.rel=k.confrelid WHERE k.contype='f' AND k.connamespace='public'::regnamespace`;
/** A read-only question for another database: are its keys the ones that were measured?
 * The measurement holds for the schema of this repository, and a database can differ. */
export async function keysCheck(db: { query(sql: string): Promise<{ rows: any[] }> }): Promise<string> {
  // Sorted here: a database sorts underscores by its own locale.
  const { rows: found } = await db.query(FOLLOWED), key = (row: any) => [row.child, row.columns, row.parent, row.rule].join('\0'), rows = [...found].sort((a, b) => (key(a) < key(b) ? -1 : 1));
  const bareName = (name: string) => name.replace(/^public\./, '').replaceAll('"', '');
  return `-- Are the keys of this database the ones that the proposals were measured with?
--
-- lib/deletion/tableFates.snapshot.json says what a deletion leaves in each table. It was
-- measured on the schema of this repository. A key that takes a row along there, and only
-- lets go of it here, changes the answer. This compares every key that a deletion follows.
--
-- Read-only, and the transaction enforces it. It reads the catalog and no row of any table,
-- and prints one JSON object with names of tables and columns.
--   psql "$TARGET_URL" -X -At -v ON_ERROR_STOP=1 -f table-keys-check.sql
--
-- different        the key does something else: c takes the row along, n lets go of it,
--                  a and r refuse. Measure that table again before anybody relies on its line.
-- missing          the table is there and the key is not, so nothing clears that column.
-- new              a key to a person that was not there when it was measured.
-- absent_tables    tables of a migration that this database does not have yet. No fault.
-- same             has to be the large number.
--
-- Written by src/test/helpers/tableFatesSnapshot.ts, never by hand.
BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path=pg_catalog;
WITH measured(child,columns,parent,rule) AS (VALUES
${rows.map(({ child, columns, parent, rule }) => `  ('${bareName(child)}','${columns}','${bareName(parent)}','${rule}')`).join(',\n')}
), live AS (
  SELECT replace(k.conrelid::regclass::text,'public.','') AS child, (SELECT string_agg(a.attname,',' ORDER BY u.at) FROM unnest(k.conkey) WITH ORDINALITY u(num,at) JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=u.num) AS columns,
    replace(k.confrelid::regclass::text,'public.','') AS parent, k.confdeltype::text AS rule
  FROM pg_constraint k WHERE k.contype='f' AND k.connamespace='public'::regnamespace
), compared AS (
  SELECT m.child, m.columns, m.parent, m.rule AS measured, (SELECT string_agg(DISTINCT l.rule,',') FROM live l WHERE (l.child,l.columns,l.parent)=(m.child,m.columns,m.parent)) AS here,
    to_regclass('public.'||quote_ident(m.child)) IS NULL AS absent FROM measured m
)
SELECT jsonb_pretty(jsonb_build_object(
  'same',(SELECT count(*) FROM compared WHERE here=measured),
  'different',COALESCE((SELECT jsonb_agg(child||'.'||columns||' -> '||parent||': measured '||measured||', here '||here ORDER BY 1) FROM (SELECT * FROM compared WHERE here<>measured) d),'[]'),
  'missing',COALESCE((SELECT jsonb_agg(child||'.'||columns||' -> '||parent||': measured '||measured ORDER BY 1) FROM (SELECT * FROM compared WHERE here IS NULL AND NOT absent) d),'[]'),
  'new',COALESCE((SELECT jsonb_agg(l.child||'.'||l.columns||' -> '||l.parent||': '||l.rule ORDER BY 1) FROM live l WHERE l.parent IN ('profiles','auth.users')
    AND NOT EXISTS(SELECT 1 FROM measured m WHERE (m.child,m.columns,m.parent)=(l.child,l.columns,l.parent))),'[]'),
  'absent_tables',(SELECT count(DISTINCT child) FROM compared WHERE absent)));
COMMIT;
`;
}

/** A copy of the database that nobody else uses, gone when the work is done. */
export async function databaseCopy(url: string, label: string): Promise<{ url: string; drop: () => Promise<void> }> {
  const server = pressedPostgresServer(url), template = decodeURIComponent(server.pathname.slice(1)), name = `${label}_${process.pid}_${randomUUID().slice(0, 8)}`;
  const at = (database: string) => { const target = new URL(server); target.pathname = `/${database}`; return target.toString(); };
  const admin = async (sql: string) => { const client = new pg.Client({ connectionString: at('postgres') }); await client.connect(); try { await client.query(sql); } finally { await client.end(); } };
  // Other sessions on the template are short, and it can only be copied between them.
  for (let tries = 0; ; tries++) {
    try { await admin(`CREATE DATABASE "${name}" TEMPLATE "${template}"`); break; }
    catch (error) { if (tries === 100 || (error as { code?: string }).code !== '55006') throw error; await new Promise(done => setTimeout(done, 100)); }
  }
  return { url: at(name), drop: () => admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`) };
}

/** What a deletion needs to run in a test, for as long as the process lives. */
export function syntheticSettings(): void {
  Object.assign(process.env, { ACCOUNT_DELETION_ENABLED: 'true', IDENTITY_PROVIDER: 'stripe', STRIPE_IDENTITY_SECRET_KEY: 'sk_test_synthetic' });
}

async function main(): Promise<void> {
  const url = process.env.LOCAL_DB_URL; if (!url) throw new Error('LOCAL_DB_URL names no local database');
  syntheticSettings();
  const copy = await databaseCopy(url, 'table_fates');
  try {
    const world = await openFates(copy.url);
    try {
      const { fates, people } = await measureFates(world, { workers: 8, progress: (done, of) => { if (done % 100 === 0 || done === of) console.log(`${done} of ${of}`); } });
      await searchEverywhere(world, people);
      const loose = await danglingReferences(world.db, world.schema); if (loose.length > 0) console.warn(`Rows whose key leads nowhere:\n  ${loose.join('\n  ')}`);
      writeFileSync(TABLE_FATES_PATH, serializeFates(fates.map(known)));
      writeFileSync(KEYS_CHECK_PATH, await keysCheck(world.db));
      console.log(`wrote ${fates.length} fates to ${TABLE_FATES_PATH}`);
    } finally { await world.close(); }
  } finally { await copy.drop(); }
}
if (import.meta.url === `file://${process.argv[1]}`) main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
