/** Writes the list of what may be done to a table into the migration that does it.
 *
 * The migration is an ordinary SQL file, read and changed as SQL. Only the function between
 * its two marks comes from here: a line for each table with steps, taken from
 * lib/deletion/proposals. A proposal is in that list whether it has a yes or not. The
 * server asks for the yes (services/accountDeletion/approvedRulings.ts), so that giving it
 * needs no migration, and the digest makes sure that both speak of the same steps.
 *
 *   node --import tsx/esm src/scripts/renderTableRulings.ts --write   writes the list into the file
 *   node --import tsx/esm src/scripts/renderTableRulings.ts --check   fails when the file has another one
 *   node --import tsx/esm src/scripts/renderTableRulings.ts           prints the list alone
 *
 * Once a file has a number its list is not written again. A later list is a migration of its
 * own with the same two marks: LIST_FILE is the newest one, and what is written and checked.
 * RULINGS_FILE made the functions, and its list is the one it was numbered with. When a later
 * list empties a column that the lists before it did not, it needs the block of that file that
 * opens columns as well.
 *
 * test/db/accountTableRulingsProposal.db.test.ts does every proposed step to a made-up row
 * of a real schema. */
import { readFileSync, writeFileSync } from 'node:fs';
import { ACTS, stepsDigest, TABLE_PROPOSALS, type TableProposal } from '../lib/deletion/proposals/index.js';

export const RULINGS_FILE = new URL('../migrations/4420_account_table_rulings.sql', import.meta.url);
export const LIST_FILE = new URL('../test/db/proposals/account_table_rulings_suggested_place.sql', import.meta.url);
const BEGIN = '-- @@ rendered list: begin\n', END = '-- @@ rendered list: end\n', QUOTE = '$list$';

/** What no schema could carry out. Whether a table and its columns exist is a question for the database. */
export function rulingProblems(proposals: readonly TableProposal[]): string[] {
  const problems: string[] = [], seen = new Set<string>();
  for (const { table, fate, steps } of proposals) {
    const wrong = (what: string) => problems.push(`${table}: ${what}`);
    if (seen.has(table)) wrong('is proposed twice');
    seen.add(table);
    if (steps.length > 0 && fate !== 'remove' && fate !== 'unname') wrong(`"${fate}" changes nothing, and it has steps`);
    for (const { act, column, prefix, inside, addresses, number, through, empty, only, alone } of steps) {
      const names = [table, column, ...(empty ?? []), ...(through ? [through.table, through.key, through.by] : []), ...(only ? [only.column] : []),
        ...(alone ?? []).flatMap(({ table: other, key, by, of }) => [other, key, by, of ?? 'id'])];
      for (const name of names) if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) wrong(`${JSON.stringify(name)} is no name of a table or a column`);
      if (!ACTS.includes(act)) wrong(`nobody knows how to ${JSON.stringify(act)}`);
      if (act === 'delete' && empty?.length) wrong('a row that is removed has nothing left to empty');
      if (empty?.includes(column)) wrong(`${column} is changed and emptied`);
      if (prefix === '') wrong('an empty prefix is no prefix');
      if (inside && (prefix || act === 'take out')) wrong('an id inside a text is only looked for by itself');
      if (addresses !== undefined && (addresses !== 'stay' || act !== 'replace' || !inside || through)) wrong('an address can only stay where the id of the person is replaced inside a text');
      if (number !== undefined && (act !== 'replace' || !/^[a-z][a-z0-9 _-]*$/.test(number))) wrong('a number has a plain word for a name, and only `replace` uses one');
      if (only && only.in.length === 0) wrong(`no state of ${only.column} is named, so nothing would be done`);
      if (alone?.length === 0) wrong('it does not say who else could be concerned');
    }
    if (JSON.stringify(steps).includes(QUOTE)) wrong(`${QUOTE} would end the list`);
  }
  return problems;
}

/** The function with the list, one line for each table. */
export function rulingList(proposals: readonly TableProposal[] = TABLE_PROPOSALS): string {
  const problems = rulingProblems(proposals);
  if (problems.length > 0) throw new Error(`These proposals cannot be carried out:\n${problems.join('\n')}`);
  const lines = proposals.filter(({ steps }) => steps.length > 0).sort((a, b) => (a.table < b.table ? -1 : 1))
    .map(({ table, steps }) => `${JSON.stringify(table)}:${JSON.stringify({ digest: stepsDigest({ table, steps }), steps })}`);
  return `CREATE OR REPLACE FUNCTION public.account_table_rulings() RETURNS TABLE(table_name text, digest text, steps jsonb)
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT r.key, r.value->>'digest', r.value->'steps' FROM pg_catalog.jsonb_each(${QUOTE}{
${lines.map((line, at) => `${line}${at < lines.length - 1 ? ',' : ''}\n`).join('')}}${QUOTE}::pg_catalog.jsonb) r;
$fn$;
`;
}

/** The whole migration with the list of these proposals. */
export function renderTableRulings(proposals: readonly TableProposal[] = TABLE_PROPOSALS, sql = readFileSync(RULINGS_FILE, 'utf8')): string {
  const from = sql.indexOf(BEGIN) + BEGIN.length, to = sql.indexOf(END);
  if (from < BEGIN.length || to < from || sql.split(BEGIN).length !== 2 || sql.split(END).length !== 2) throw new Error('The migration has to have its two marks, each of them once');
  return sql.slice(0, from) + rulingList(proposals) + sql.slice(to);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [how, ...more] = process.argv.slice(2), count = TABLE_PROPOSALS.filter(({ steps }) => steps.length > 0).length;
  if (more.length > 0 || (how && !['--write', '--check'].includes(how))) { console.error('Usage: renderTableRulings.ts [--write | --check]'); process.exit(2); }
  if (how === '--write') { writeFileSync(LIST_FILE, renderTableRulings(TABLE_PROPOSALS, readFileSync(LIST_FILE, 'utf8'))); console.log(`The migration lists ${count} tables. This is no approval.`); }
  else if (how !== '--check') process.stdout.write(rulingList());
  else if (readFileSync(LIST_FILE, 'utf8') !== renderTableRulings(TABLE_PROPOSALS, readFileSync(LIST_FILE, 'utf8'))) {
    console.error(`✖ ${LIST_FILE.pathname.split('/').at(-1)} does not list what is proposed now. Run renderTableRulings.ts --write, and look at the difference.`);
    process.exit(1);
  } else console.log(`✓ The migration lists exactly the ${count} tables with steps that are proposed.`);
}
