/** Which records stop holding a deletion once the owner said yes to what happens to them.
 *
 * erasureHolds.ts stops a deletion before its first step while there is a row that the
 * database will not lose. The approved steps end most of these refusals. This says which
 * ones, and it decides nothing: it only reads the proposals and the approvals.
 *
 * A reference stops holding when all of this is true:
 *
 * 1. The table that refuses has a yes. While it waits for one, its rows hold as before, also
 *    when nothing would refuse any more: with the hold gone, nobody would ask about them again.
 * 2. After the steps nothing is left to refuse. Either the row it points at stays, because the
 *    steps of that table take the person out of every row. They may delete some of the rows
 *    first, but none that a row of the refusing table points at. Or the steps of the refusing
 *    table remove every such row, or empty the reference in it. A step for some of the rows is
 *    not enough.
 * 3. The database can do it. A proposal that needs another change of the database names the
 *    question for it (`asks`), and every question of the two tables has to be answered with
 *    yes. The Buddy records always need booking_records_without_person.sql. No answer is a no.
 *
 * Without an approval the list comes back as it is, and the database is not asked anything.
 *
 * erasureHolds.ts does not call this yet. In readErasureHolds, the loop over
 * REFUSING_REFERENCES becomes
 *
 *    const still = await heldAfterApproval(sc, REFUSING_REFERENCES);
 *    for (const entry of still.references) await check(entry.hold, () => isHeld(sc, userId, entry));
 *
 * and the line after it begins with `if (still.contributions)`. Two captioned texts of one
 * person in one album collide as soon as their posts are gone, which is long before the last
 * steps. So they only stop holding when every text of theirs goes at the first moment. An open
 * dispute, a booking under way and an open payment are asked for by themselves and hold as
 * before. */
import { APPROVALS, approvedProposals } from '../../lib/deletion/approvals.js';
import { TABLE_PROPOSALS, type RulingStep, type TableProposal } from '../../lib/deletion/proposals/index.js';
import { approvedWork, type Rulings } from './approvedRulings.js';
import type { REFUSING_REFERENCES } from './erasureHolds.js';

export type Refusal = typeof REFUSING_REFERENCES[number];
/** What still has to be asked. `contributions`: whether two captioned texts of theirs in one album still collide. */
export interface StillHeld { references: readonly Refusal[]; contributions: boolean }

/** Whether a booking can stay without its traveller, and a Buddy page without its Buddy. */
export const BOOKING_RECORDS_READY = 'account_booking_records_ready';
/** The questions, written out as in approvedRulings.ts, so that the check for schema that is
 * not applied yet sees the names. Another one is answered with no. */
const QUESTIONS: Readonly<Record<string, (sc: any) => PromiseLike<{ data: unknown; error: any }>>> = {
  account_booking_records_ready: sc => sc.rpc('account_booking_records_ready'),
  account_table_doors_ready: sc => sc.rpc('account_table_doors_ready'),
};
/** A rule of this table asks for the owner of a circle chat, and no step can end that. So a
 * proposal for it counts only with a question about the change of that rule. */
const HELD_BY_A_RULE = 'message_threads';
/** No proposal waits for these two. The payments of a booking stay (OD-PAY-8). The lines of a
 * booking's ledger refuse every delete (3510), and a line about the person is a hold of its
 * own (LEDGER_READS), which this does not touch. */
const ANSWERED_BEFORE: ReadonlySet<string> = new Set(['rent_buddy_booking_payments', 'rent_buddy_earnings_entries']);
/** A restriction cites an event of the person it restricts, who stands in this column. */
const SAME_PERSON: Readonly<Record<string, string>> = { trust_restrictions: 'user_id' };

const forEveryRow = ({ only, alone, inside, prefix }: RulingStep): boolean => !only && !alone && !inside && !prefix;
/** This delete leaves out every row that a row of the refusing table points at. `by` is a
 * column that always has a value and never the person: the id of that row, or the reference. */
const leavesOut = ({ alone = [] }: RulingStep, table: string, column: string): boolean =>
  alone.some(each => each.table === table && each.key === column && (each.of ?? 'id') === 'id' && ['id', column].includes(each.by));
/** The row that is pointed at stays, and nobody is in this column any more. */
const staysWithout = (steps: readonly RulingStep[], by: string, table: string, column: string): boolean => steps.every(step => step.act !== 'delete' || leavesOut(step, table, column))
  && steps.some(step => step.act === 'clear' && step.column === by && !step.through && forEveryRow(step));
/** No row of the refusing table points at a row of theirs any more. */
const letsGo = (steps: readonly RulingStep[], table: string, column: string, owned: string, by: string): boolean => steps.some(step => {
  if (!forEveryRow(step)) return false;
  if (step.column === SAME_PERSON[table] && !step.through) return step.act === 'delete' || (step.empty ?? []).includes(column);
  if (step.column !== column || !['delete', 'clear'].includes(step.act)) return false;
  // Where the column holds the person, there is no other table to go through.
  return owned === 'profiles' ? !step.through : step.through?.table === owned && step.through.key === 'id' && step.through.by === by;
});

/** What still holds, in the same order and the same shape. `can` answers the questions of rule 3. */
export function stillHeld(references: readonly Refusal[], can: (question: string) => boolean, given: Rulings = { proposals: TABLE_PROPOSALS, approvals: APPROVALS }): StillHeld {
  // With a yes that does not fit, no step is carried out.
  if (given.approvals.length === 0 || approvedWork(given).problems.length > 0) return { references, contributions: true };
  const approved = new Map(approvedProposals(given.proposals, given.approvals).approved.map(proposal => [proposal.table, proposal]));
  const able = (...tables: Array<TableProposal | undefined>) => tables.every(one => !one || (one.asks ? can(one.asks) : one.table !== HELD_BY_A_RULE));
  const settled = ({ owned, by }: Refusal, table: string, column: string): boolean => {
    const refusing = approved.get(table), pointedAt = approved.get(owned);
    if (!refusing && !(pointedAt && ANSWERED_BEFORE.has(table)) || !able(refusing, pointedAt) || owned.startsWith('rent_buddy_') && !can(BOOKING_RECORDS_READY)) return false;
    return Boolean(pointedAt && staysWithout(pointedAt.steps, by, table, column)) || Boolean(refusing && letsGo(refusing.steps, table, column, owned, by));
  };
  const left = references.map(entry => ({ ...entry, references: entry.references.filter(([table, column]) => !settled(entry, table, column)) }));
  const texts = approved.get('shared_moment_contributions'), goes = texts?.steps.some(step => step.act === 'delete' && step.column === 'contributor_id' && !step.through && forEveryRow(step));
  return { references: left.filter(entry => entry.references.length > 0), contributions: !(texts?.first && goes && able(texts)) };
}

/** The same, with the database asked. A question is only asked when a yes depends on it. */
export async function heldAfterApproval(sc: any, references: readonly Refusal[], given?: Rulings): Promise<StillHeld> {
  const questions = new Set<string>(); stillHeld(references, question => { questions.add(question); return true; }, given);
  const answers = new Map<string, boolean>();
  for (const question of questions) {
    try { const answer = await QUESTIONS[question]?.(sc); answers.set(question, !answer?.error && answer?.data === true); } catch { answers.set(question, false); }
  }
  return stillHeld(references, question => answers.get(question) === true, given);
}
