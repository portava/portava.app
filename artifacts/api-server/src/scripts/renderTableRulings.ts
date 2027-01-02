/** Render the proposed list and compare it with the installed chain.
 *
 * The migration is an ordinary SQL file, read and changed as SQL. Only the function between
 * its two marks comes from here: a line for each table with steps, taken from
 * lib/deletion/proposals. A proposal is in that list whether it has a yes or not. The
 * server asks for the yes (services/accountDeletion/approvedRulings.ts), so that giving it
 * needs no migration, and the digest makes sure that both speak of the same steps.
 *
 *   Numbered lists are immutable. Propose a subsequent migration for any change.
 *   node --import tsx/esm src/scripts/renderTableRulings.ts --check   fails when the file has another one
 *   node --import tsx/esm src/scripts/renderTableRulings.ts           prints the list alone
 *
 * Once the file has a number it is not written again. A later list is a migration of its
 * own, with what the last form prints and the block that opens columns after it.
 *
 * test/db/accountTableRulingsProposal.db.test.ts does every proposed step to a made-up row
 * of a real schema. */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ACTS, stepsDigest, TABLE_PROPOSALS, type TableProposal } from '../lib/deletion/proposals/index.js';

export const RULINGS_FILE = new URL('../migrations/4420_account_table_rulings.sql', import.meta.url);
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

/** 4504 updates one rule in the function created by 4420. Verify the two function
 * bodies against the SQL guards before comparing the result with the worker. */
export function effectiveRulings(sql = readFileSync(RULINGS_FILE, 'utf8'),
  patch = readFileSync(new URL('../migrations/4504_account_suggested_place_ruling.sql', import.meta.url), 'utf8')): string {
  const before = /needle text := \$old\$([^\n]+)\$old\$;/.exec(patch)?.[1];
  const after = /replacement text := \$new\$([^\n]+)\$new\$;/.exec(patch)?.[1];
  const key = '"buddy_booking_change_requests":';
  if (!before?.startsWith(key) || !after?.startsWith(key) || sql.split(before).length !== 2)
    throw new Error('4504 needs one matching Buddy rule in 4420');
  const digest = (file: string) => {
    const body = file.slice(file.indexOf(BEGIN), file.indexOf(END)).split('$fn$');
    if (body.length !== 3) throw new Error('4420 needs one marked function');
    return createHash('sha256').update(body[1]!).digest('hex');
  };
  const effective = sql.replace(before, () => after);
  if (digest(sql) !== /prior_hash text := '([0-9a-f]{64})'/.exec(patch)?.[1]
      || digest(effective) !== /wanted text := '([0-9a-f]{64})'/.exec(patch)?.[1])
    throw new Error('4504 function digest mismatch');
  return effective;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [how, ...more] = process.argv.slice(2), count = TABLE_PROPOSALS.filter(({ steps }) => steps.length > 0).length;
  if (more.length > 0 || (how && !['--write', '--check'].includes(how))) { console.error('Usage: renderTableRulings.ts [--write | --check]'); process.exit(2); }
  if (how === '--write') { console.error('Numbered migrations are immutable. Prepare a new migration.'); process.exit(2); }
  else if (how !== '--check') process.stdout.write(rulingList());
  else if (effectiveRulings() !== renderTableRulings()) {
    console.error('✖ The 4420 and 4504 list differs from the worker proposals.');
    process.exit(1);
  } else console.log(`✓ The migration lists exactly the ${count} tables with steps that are proposed.`);
}
