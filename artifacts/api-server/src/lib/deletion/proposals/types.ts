/** What is proposed for each table when its person deletes the account.
 *
 * A proposal is NOT a decision. The owner decides group by group, approvals.ts holds
 * the answers, and approvedRulings.ts carries out only what has one. Until then these
 * lines change nothing, and deletionDispositions.ts still calls the tables undecided. */
import { createHash } from 'node:crypto';

/** goes: the deletion removes it today, and a measurement shows it.
 * remove: the rows go. unname: the rows stay without the person. keep: they stay as
 * they are, for a reason a user can be shown. ask: nothing can be proposed without the owner. */
export const FATES = ['goes', 'remove', 'unname', 'keep', 'ask'] as const;
export type Fate = (typeof FATES)[number];

/** delete: the rows. clear: the column, to NULL. take out: the id, from a list.
 * replace: the id, by a number made for this deletion that leads to nobody. */
export const ACTS = ['delete', 'clear', 'take out', 'replace'] as const;
/** One statement about the rows of a table that name the person. */
export interface RulingStep {
  act: (typeof ACTS)[number];
  /** The column that names the person. */
  column: string;
  /** What stands before the id in a text column, such as `user:`. */
  prefix?: string;
  /** The id does not fill the column: it stands somewhere inside this text or document. `replace` then changes only the id, wherever it stands. */
  inside?: true;
  /** For `replace` with `inside`: the id stays where it is the folder in the address of a stored file. Otherwise the address would
   * lead nowhere, and nobody could find the file any more. For what is kept as evidence. */
  addresses?: 'stay';
  /** `replace` uses one number for each table. Steps with the same word here use the same one, for tables that are compared with each other. */
  number?: string;
  /** For rows that do not name the person themselves: `column` holds the `key` of a row in this table, and `by` names the person there.
   * With `inside` that key stands somewhere inside the text or document, and `take out` takes it from a list. */
  through?: { table: string; key: string; by: string };
  /** Emptied in the same rows: what the person wrote, or what still leads to them. NULL, or an empty value where the column needs one. */
  empty?: readonly string[];
  /** Only rows in one of these states. The others are left alone. */
  only?: { column: string; in: readonly string[] };
  /** Only rows that concern nobody else: none of these tables has a row whose `key` is this row's `of` (its id, if not said)
   * and whose `by` names another person. A trip with nobody else on it goes, a shared one stays. With `by: 'id'`, or the same
   * column as `key`, any row counts, whoever it is about: a chat, or a report that would refuse to let the row go. */
  alone?: ReadonlyArray<{ table: string; key: string; by: string; of?: string }>;
}

/** A delete without a condition takes every row of the person. Rows that are to stay may only
 * be deleted in part: where they concern nobody else, or in certain states. */
export const takesEveryRow = ({ act, alone, only }: RulingStep): boolean => act === 'delete' && !alone && !only;

export interface TableProposal {
  table: string;
  /** The question of the owner's list that this table belongs to. */
  group: string;
  fate: Fate;
  /** What is done, in this order. Empty unless the fate is `remove` or `unname`; empty there too when the database already does it. */
  steps: readonly RulingStep[];
  /** Also done right after the claim, before any content goes: its rows are found through posts or messages of theirs, and those are gone at the end. */
  first?: true;
  /** Tables whose rows hold these rows by a key that refuses. Their own steps have to be done before. */
  after?: readonly string[];
  /** What the table holds, in plain words. */
  holds: string;
  /** The reason, as it could be shown to the person. */
  why: string;
  /** What was measured, and the code that writes it as file:line. */
  evidence: string;
  /** Who else notices. */
  others?: string;
  /** What a lawyer has to confirm. */
  lawyer?: string;
  /** What has to be built or changed first. The owner's yes alone is not enough for this table. */
  needs?: string;
  /** The function of the database that says whether the change this needs is installed. It takes nothing and answers true or false. */
  asks?: string;
  /** What is not certain. */
  doubt?: string;
}
/** One question of the owner's list. */
export interface ProposalGroup { id: string; title: string; suggestion: string; why: string }
/** One file for each question: its words, and the tables that a yes to it covers. */
export interface GroupProposals { group: ProposalGroup; tables: ReadonlyArray<Omit<TableProposal, 'group'>> }

const canonical = (value: any): any => (Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => [key, canonical(value[key])])) : value);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
/** Names exactly what is done to one table. The migration carries the same digest, so
 * the database refuses a table whose steps are not the ones that were approved. */
export const stepsDigest = ({ table, steps }: Pick<TableProposal, 'table' | 'steps'>): string => digest([table, steps]);
/** Names exactly what a group proposes: which tables, and what happens to each. The
 * words may still be corrected afterwards, the effect may not. */
export const groupDigest = (group: string, proposals: readonly TableProposal[]): string => digest([group, proposals
  .filter(proposal => proposal.group === group).map(({ table, fate, steps, first }) => [table, fate, steps, first ?? false]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1))]);
