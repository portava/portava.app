/** What a real local deletion left in each table (tableFates.snapshot.json), and whether the
 * proposals for the owner fit it.
 *
 * The file is written by test/helpers/tableFatesSnapshot.ts and held to the live schema by
 * test/db/accountDeletionTableFates.db.test.ts. It says what happens, never what should. */
import { readFileSync } from 'node:fs';
import type { LeftoverId } from './leftoverIds.js';
import { takesEveryRow, type TableProposal } from './proposals/types.js';

/** gone: the row went. unnamed: it stayed without the person. left: it still names them.
 * untouched: it hangs on a row that stayed. held: the deletion refused because of it. */
export type Outcome = 'gone' | 'unnamed' | 'left' | 'untouched' | 'held' | 'not made';
export interface KnownFate {
  table: string; column: string;
  /** own: the column names the person who left. attached: the row is somebody else's and hangs on a row of theirs, in the table `to`. */
  link: 'own' | 'attached'; to?: string;
  outcome: Outcome;
  /** What refused. */
  why?: string;
}
export const TABLE_FATES_PATH = new URL('./tableFates.snapshot.json', import.meta.url).pathname;
export const readFates = (path = TABLE_FATES_PATH): KnownFate[] => JSON.parse(readFileSync(path, 'utf8')).fates;

export interface EvidenceProblem { kind: string; table: string; detail: string }
/** A proposal has to say what the measurement shows, reach every column that still names the
 * person, and agree with the older line about the same column. */
export function evidenceProblems(proposals: readonly TableProposal[], fates: readonly KnownFate[], leftovers: readonly LeftoverId[]): EvidenceProblem[] {
  const problems: EvidenceProblem[] = [], say = (kind: string, table: string, detail: string) => { problems.push({ kind, table, detail }); };
  const line = (table: string, column: string) => leftovers.find(each => each.table === table && each.columns.includes(column));
  for (const { table, fate, steps, needs } of proposals) {
    const measured = fates.filter(each => each.table === table), own = measured.filter(({ link }) => link === 'own');
    // Without a column of its own, a row goes where the row goes that it hangs on.
    const stays = (own.length > 0 ? own : measured).filter(({ outcome }) => outcome !== 'gone');
    const named = stays.map(({ column, outcome }) => `${column} ${outcome}`).join(', ');
    if (fate === 'goes' && measured.length > 0 && stays.length > 0) say('NOT WHAT WAS MEASURED', table, `is said to go by itself, and the measurement says: ${named}.`);
    // With `needs` it says itself that something is missing.
    if (fate !== 'remove' && fate !== 'unname' || needs) continue;
    for (const { column } of own.filter(({ outcome }) => outcome === 'left')) {
      const known = line(table, column)?.ruling;
      if (known === 'no person' || known === 'gone' || known === 'keep') continue;
      if (!steps.some(step => step.column === column)) say('STILL NAMES THEM', `${table}.${column}`, 'names the person after a deletion, and no step of the proposal is about it.');
    }
  }
  for (const { table, columns, ruling } of leftovers) {
    if (ruling === 'gone' || ruling === 'no person') continue;
    const proposal = proposals.find(each => each.table === table);
    if (!proposal) { say('LEFTOVER WITHOUT A PROPOSAL', table, `is in leftoverIds.ts (${ruling}: ${columns.join(', ')}), and no proposal covers it.`); continue; }
    for (const column of columns) {
      const acts = proposal.steps.filter(step => step.column === column).map(({ act }) => act);
      // `clear` is said of the whole row, and that goes with a delete by another column as well.
      const done = acts.length > 0 || Boolean(proposal.needs) || ruling === 'clear' && proposal.steps.some(takesEveryRow);
      const fits = ruling === 'keep' ? acts.length === 0 : proposal.fate !== 'keep' && done || proposal.fate === 'ask';
      if (!fits) say('TWO PROPOSALS DISAGREE', `${table}.${column}`, `is "${ruling}" in leftoverIds.ts, and the proposal ${proposal.fate === 'keep' ? 'keeps it' : acts.length > 0 ? `says ${acts.join(', ')}` : 'does nothing with it'}. Decide which one is right, and correct the other.`);
    }
  }
  return problems;
}
