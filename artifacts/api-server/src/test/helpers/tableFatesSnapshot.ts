/** The measured fates as a file that a person can read, and that the check and the suite compare with.
 *
 *   LOCAL_DB_URL=... node --import tsx/esm src/test/helpers/tableFatesSnapshot.ts
 *
 * measures every table again on a copy of that database (about three minutes) and writes
 * the file. Run it after a migration that brings a table or a key to a person, read the
 * difference, and commit it. It is evidence and decides nothing. */
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { measureFates, openFates, searchEverywhere, type Fate, type Outcome } from './tableFates.js';
import { danglingReferences } from './syntheticRows.js';
import { pressedPostgresServer } from '../db/pressedPostgres.js';

export const TABLE_FATES_PATH = new URL('../../lib/deletion/tableFates.snapshot.json', import.meta.url).pathname;
export interface KnownFate { table: string; column: string; link: Fate['link']; to?: string; outcome: Outcome; why?: string }

const bare = (table: string) => table.replace(/^public\./, '');
/** What refused, without the words around it. */
const reason = (note = '') => /erasure_held:([\w,]+)/.exec(note)?.[1]?.replaceAll('_', ' ') ?? /constraint "(\w+)"/.exec(note)?.[1] ?? /(generated_column \w+)/.exec(note)?.[1] ?? /^(\w+):/.exec(note)?.[1];
export const known = ({ table, column, link, to, outcome, note }: Fate): KnownFate => ({ table: bare(table), column, link, ...(to && { to: bare(to) }), outcome, ...((outcome === 'held' || outcome === 'not made') && { why: reason(note) }) });
export const linkOf = ({ table, column, link, to }: Pick<KnownFate, 'table' | 'column' | 'link' | 'to'>) => `${table}.${column}${link === 'attached' ? ` on ${to}` : ''}`;
const README = 'What a real local deletion left in each table. Written by src/test/helpers/tableFatesSnapshot.ts, never by hand. own: the column names the person who left. '
  + 'attached: the row belongs to somebody else and hangs on a row of theirs. gone: the row went. unnamed: it stayed without them. left: it still names them. untouched: it hangs on a row that stayed. held: the deletion refused.';

export function serializeFates(fates: readonly KnownFate[]): string {
  const lines = [...fates].sort((a, b) => (a.link + linkOf(a) < b.link + linkOf(b) ? -1 : 1)).map(fate => `  ${JSON.stringify(fate)}`);
  return `{\n "_readme": ${JSON.stringify(README)},\n "fates": [\n${lines.join(',\n')}\n ]\n}\n`;
}
export const readFates = (path = TABLE_FATES_PATH): KnownFate[] => JSON.parse(readFileSync(path, 'utf8')).fates;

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
      console.log(`wrote ${fates.length} fates to ${TABLE_FATES_PATH}`);
    } finally { await world.close(); }
  } finally { await copy.drop(); }
}
if (import.meta.url === `file://${process.argv[1]}`) main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
